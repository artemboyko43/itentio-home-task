import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type Program } from '@prisma/client';
import { CLOCK, type Clock } from './clock';
import { DomainException } from '../common/errors/domain.exception';
import { INTERNAL_DETAIL } from '../common/errors/problem-details';
import { decodeCursor, encodeCursor } from '../common/http/cursor';
import { assertCurrency } from '../common/money/currency';
import { formatMinor, formatRate, RATE_SCALE } from '../common/money/money';
import {
  FX_RATE_PROVIDER,
  type FxQuote,
  type FxRateProvider,
} from '../fx/fx-rate.provider';
import { MetricsService, type ReserveResult } from '../metrics/metrics.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  reconcile,
  resolveLimit,
  type SnapshotReservation,
  type SourceWrite,
} from '../treasury/reconcile';
import { TreasuryMessageError } from '../treasury/treasury-message.error';
import {
  presentLedgerEntry,
  type LedgerPage,
} from '../ledger/ledger.presenter';
import {
  presentReservation,
  type QuoteView,
  type ReservationPage,
  type ReservationView,
} from './reservation-view';

export type OpenProgram = {
  name: string;
  currency: string;
  creditLimitMinor: bigint;
  actorSubject: string;
  correlationId: string;
};

export type ReserveInvoice = {
  programId: string;
  externalInvoiceId: string;
  sourceAmountMinor: bigint;
  sourceCurrency: string;
  actorSubject: string;
  correlationId: string;
  idempotencyKey: string;
  method: string;
  path: string;
  requestHash: string;
};

export type StoredResponse = {
  status: number;
  body: ReservationView;
};

export type ReleaseReservation = {
  reservationId: string;
  actorSubject: string;
  correlationId: string;
  idempotencyKey: string;
  method: string;
  path: string;
  requestHash: string;
};

type IdempotentCall = {
  actorSubject: string;
  method: string;
  path: string;
  idempotencyKey: string;
  requestHash: string;
};

type LockedProgram = {
  id: string;
  currency: string;
  creditLimitMinor: bigint | number | string;
  reservedMinor: bigint | number | string;
  status: 'ACTIVE' | 'SUSPENDED';
  limitSequence: bigint | number | string;
  snapshotSequence: bigint | number | string;
  version: number | string;
};

export type ApplyLimitUpdate = {
  eventId: string;
  topic: string;
  sequence: bigint;
  programId: string;
  currency: string;
  creditLimitMinor: bigint;
  status: 'ACTIVE' | 'SUSPENDED';
  payload: Prisma.InputJsonValue;
};

export type LimitUpdateOutcome = 'applied' | 'stale' | 'duplicate';

export type ApplySnapshot = {
  eventId: string;
  topic: string;
  sequence: bigint;
  programId: string;
  asOf: Date;
  currency: string;
  creditLimitMinor: bigint;
  limitSequence: bigint;
  status: 'ACTIVE' | 'SUSPENDED';
  reservations: SnapshotReservation[];
  payload: Prisma.InputJsonValue;
};

@Injectable()
export class CapacityAccountService {
  private readonly logger = new Logger(CapacityAccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FX_RATE_PROVIDER) private readonly fx: FxRateProvider,
    private readonly metrics: MetricsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async openProgram(input: OpenProgram): Promise<Program> {
    const currency = knownCurrency(input.currency);
    const creditLimitMinor = input.creditLimitMinor;

    return this.prisma.$transaction(async (tx) => {
      const program = await tx.program.create({
        data: {
          id: randomUUID(),
          name: input.name,
          currency,
          creditLimitMinor,
        },
      });
      await tx.capacityLedgerEntry.create({
        data: {
          id: randomUUID(),
          programId: program.id,
          type: 'LIMIT_SET',
          reservedDeltaMinor: 0n,
          reservedAfterMinor: 0n,
          limitAfterMinor: creditLimitMinor,
          actorSubject: input.actorSubject,
          correlationId: input.correlationId,
          metadata: { creditLimitMinor: formatMinor(creditLimitMinor) },
        },
      });
      return program;
    });
  }

  async getProgram(id: string): Promise<Program> {
    const program = await this.prisma.program.findUnique({ where: { id } });
    if (!program) {
      throw new DomainException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        'Not found',
        `Program ${id} was not found.`,
      );
    }
    return program;
  }

  async getReservation(id: string): Promise<ReservationView> {
    const reservation = await this.prisma.reservation.findUnique({
      where: { id },
      include: { program: true },
    });
    if (!reservation) {
      throw new DomainException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        'Not found',
        `Reservation ${id} was not found.`,
      );
    }
    return presentReservation(
      reservation,
      reservation.program.currency,
      reservation.program.creditLimitMinor - reservation.program.reservedMinor,
    );
  }

  async listReservations(input: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    limit: number;
    cursor?: string;
  }): Promise<ReservationPage> {
    const program = await this.getProgram(input.programId);
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const statusFilter = input.status
      ? Prisma.sql`AND status::text = ${input.status}`
      : Prisma.empty;
    const cursorFilter = cursor
      ? Prisma.sql`AND (
          created_at < CAST(${cursor.createdAt} AS timestamptz)
          OR (
            created_at = CAST(${cursor.createdAt} AS timestamptz)
            AND id < CAST(${cursor.id} AS uuid)
          )
        )`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { id: string; createdAt: string }[]
    >`
      SELECT id,
             to_char(
               created_at AT TIME ZONE 'UTC',
               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
             ) AS "createdAt"
      FROM reservations
      WHERE program_id = CAST(${program.id} AS uuid)
      ${statusFilter}
      ${cursorFilter}
      ORDER BY created_at DESC, id DESC
      LIMIT ${input.limit + 1}
    `;
    const page = rows.slice(0, input.limit);
    const records = await this.prisma.reservation.findMany({
      where: { id: { in: page.map((row) => row.id) } },
    });
    const byId = new Map(records.map((row) => [row.id, row]));
    const available = program.creditLimitMinor - program.reservedMinor;
    const last = page.at(-1);
    return {
      data: page.flatMap((row) => {
        const reservation = byId.get(row.id);
        return reservation
          ? [presentReservation(reservation, program.currency, available)]
          : [];
      }),
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor(last.createdAt, last.id)
          : null,
    };
  }

  async listLedger(input: {
    programId: string;
    limit: number;
    cursor?: string;
  }): Promise<LedgerPage> {
    const program = await this.getProgram(input.programId);
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const cursorFilter = cursor
      ? Prisma.sql`AND (
          created_at < CAST(${cursor.createdAt} AS timestamptz)
          OR (
            created_at = CAST(${cursor.createdAt} AS timestamptz)
            AND id < CAST(${cursor.id} AS uuid)
          )
        )`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { id: string; createdAt: string }[]
    >`
      SELECT id,
             to_char(
               created_at AT TIME ZONE 'UTC',
               'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
             ) AS "createdAt"
      FROM capacity_ledger_entries
      WHERE program_id = CAST(${program.id} AS uuid)
      ${cursorFilter}
      ORDER BY created_at DESC, id DESC
      LIMIT ${input.limit + 1}
    `;
    const page = rows.slice(0, input.limit);
    const records = await this.prisma.capacityLedgerEntry.findMany({
      where: { id: { in: page.map((row) => row.id) } },
    });
    const byId = new Map(records.map((row) => [row.id, row]));
    const last = page.at(-1);
    return {
      data: page.flatMap((row) => {
        const entry = byId.get(row.id);
        return entry ? [presentLedgerEntry(entry, row.createdAt)] : [];
      }),
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor(last.createdAt, last.id)
          : null,
    };
  }

  async release(input: ReleaseReservation): Promise<StoredResponse> {
    const preview = await this.prisma.reservation.findUnique({
      where: { id: input.reservationId },
    });
    if (!preview) {
      throw missingReservation(input.reservationId);
    }
    return this.releaseWithRetry(input, preview.programId);
  }

  async quote(input: {
    programId: string;
    sourceCurrency: string;
    sourceAmountMinor: bigint;
  }): Promise<QuoteView> {
    const program = await this.getProgram(input.programId);
    if (program.status !== 'ACTIVE') {
      throw notActive(program.id);
    }
    const quoted = await this.fx.quote(
      input.sourceCurrency,
      program.currency,
      input.sourceAmountMinor,
    );
    const available = program.creditLimitMinor - program.reservedMinor;
    return {
      indicative: true,
      programId: program.id,
      programCurrency: program.currency,
      sourceAmountMinor: formatMinor(input.sourceAmountMinor),
      sourceCurrency: input.sourceCurrency,
      programAmountMinor: formatMinor(quoted.programAmountMinor),
      fxRate: formatRate(quoted.numerator, quoted.denominator),
      fxAsOf: quoted.asOf.toISOString(),
      availableMinor: formatMinor(available),
      sufficient: available >= quoted.programAmountMinor,
    };
  }

  async reserve(input: ReserveInvoice): Promise<StoredResponse> {
    const stop = this.metrics.reserveDuration.startTimer();
    try {
      const preview = await this.getProgram(input.programId);
      const quoted = await this.fx.quote(
        input.sourceCurrency,
        preview.currency,
        input.sourceAmountMinor,
      );
      const result = await this.reserveWithRetry(input, quoted);
      this.count('reserved', input.programId);
      return result;
    } catch (error) {
      const insufficient =
        error instanceof DomainException &&
        error.code === 'INSUFFICIENT_CAPACITY';
      this.count(insufficient ? 'insufficient' : 'rejected', input.programId);
      throw error;
    } finally {
      stop();
    }
  }

  private count(result: ReserveResult, programId: string): void {
    this.metrics.reservations.inc({ result });
    if (result === 'reserved') {
      return;
    }
    this.logger.log(
      JSON.stringify({
        result,
        programId,
        msg:
          result === 'insufficient'
            ? 'Insufficient capacity'
            : 'Reserve rejected',
      }),
    );
  }

  private async reserveWithRetry(
    input: ReserveInvoice,
    quoted: FxQuote,
  ): Promise<StoredResponse> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.writeReserve(input, quoted);
      } catch (error) {
        if (error instanceof DomainException) {
          throw error;
        }
        const kind = uniqueKind(error);
        if (kind === 'idempotency') {
          return this.readIdempotentReply(input);
        }
        if (kind === 'invoice') {
          throw invoiceReserved(input.programId, input.externalInvoiceId);
        }
        if (isRetryable(error) && attempt < 2) {
          last = error;
          continue;
        }
        throw error;
      }
    }
    throw last;
  }

  private async writeReserve(
    input: ReserveInvoice,
    quoted: FxQuote,
  ): Promise<StoredResponse> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await lockProgram(tx, input.programId);
        const existing = await tx.idempotencyRecord.findUnique({
          where: { actorSubject_method_path_key: idempotencyWhere(input) },
        });
        if (existing) {
          return replyFromRecord(existing, input.requestHash);
        }
        if (locked.status !== 'ACTIVE') {
          throw notActive(locked.id);
        }
        const reservation = await tx.reservation.findUnique({
          where: {
            programId_externalInvoiceId: {
              programId: locked.id,
              externalInvoiceId: input.externalInvoiceId,
            },
          },
        });
        if (reservation) {
          throw invoiceReserved(locked.id, input.externalInvoiceId);
        }

        const creditLimitMinor = asMinor(locked.creditLimitMinor);
        const reservedMinor = asMinor(locked.reservedMinor);
        const available = creditLimitMinor - reservedMinor;
        if (available < quoted.programAmountMinor) {
          throw insufficient(locked.id, available, quoted.programAmountMinor);
        }

        const reservedAt = this.clock();
        const created = await tx.reservation.create({
          data: {
            id: randomUUID(),
            programId: locked.id,
            externalInvoiceId: input.externalInvoiceId,
            status: 'ACTIVE',
            origin: 'API',
            sourceAmountMinor: input.sourceAmountMinor,
            sourceCurrency: input.sourceCurrency,
            programAmountMinor: quoted.programAmountMinor,
            fxNumerator: quoted.numerator,
            fxDenominator: quoted.denominator,
            fxAsOf: quoted.asOf,
            reservedAt,
          },
        });
        const reservedAfter = reservedMinor + quoted.programAmountMinor;
        const updated = await tx.program.updateMany({
          where: { id: locked.id, version: Number(locked.version) },
          data: {
            reservedMinor: reservedAfter,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new VersionMismatchError();
        }
        await tx.capacityLedgerEntry.create({
          data: {
            id: randomUUID(),
            programId: locked.id,
            reservationId: created.id,
            type: 'RESERVE',
            reservedDeltaMinor: quoted.programAmountMinor,
            reservedAfterMinor: reservedAfter,
            limitAfterMinor: creditLimitMinor,
            actorSubject: input.actorSubject,
            correlationId: input.correlationId,
            metadata: {},
          },
        });
        const body = presentReservation(
          created,
          locked.currency,
          creditLimitMinor - reservedAfter,
        );
        await tx.idempotencyRecord.create({
          data: {
            id: randomUUID(),
            actorSubject: input.actorSubject,
            key: input.idempotencyKey,
            method: input.method,
            path: input.path,
            requestHash: input.requestHash,
            responseStatus: HttpStatus.CREATED,
            responseBody: body,
          },
        });
        return { status: HttpStatus.CREATED, body };
      },
      {
        timeout: 20_000,
        maxWait: 5_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  private async readIdempotentReply(
    input: IdempotentCall,
  ): Promise<StoredResponse> {
    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: { actorSubject_method_path_key: idempotencyWhere(input) },
    });
    if (!existing) {
      throw new DomainException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'INTERNAL',
        'Internal server error',
        'The server could not complete the request.',
      );
    }
    return replyFromRecord(existing, input.requestHash);
  }

  private async releaseWithRetry(
    input: ReleaseReservation,
    programId: string,
  ): Promise<StoredResponse> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.writeRelease(input, programId);
      } catch (error) {
        if (error instanceof DomainException) {
          throw error;
        }
        if (uniqueKind(error) === 'idempotency') {
          return this.readIdempotentReply(input);
        }
        if (isRetryable(error) && attempt < 2) {
          last = error;
          continue;
        }
        throw error;
      }
    }
    throw last;
  }

  private async writeRelease(
    input: ReleaseReservation,
    programId: string,
  ): Promise<StoredResponse> {
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await lockProgram(tx, programId);
        const existing = await tx.idempotencyRecord.findUnique({
          where: { actorSubject_method_path_key: idempotencyWhere(input) },
        });
        if (existing) {
          return replyFromRecord(existing, input.requestHash);
        }

        const reservation = await tx.reservation.findUnique({
          where: { id: input.reservationId },
        });
        if (!reservation || reservation.programId !== locked.id) {
          throw missingReservation(input.reservationId);
        }

        const creditLimitMinor = asMinor(locked.creditLimitMinor);
        const reservedMinor = asMinor(locked.reservedMinor);
        if (reservation.status === 'RELEASED') {
          const body = presentReservation(
            reservation,
            locked.currency,
            creditLimitMinor - reservedMinor,
          );
          await tx.idempotencyRecord.create({
            data: idempotencyData(input, HttpStatus.OK, body),
          });
          return { status: HttpStatus.OK, body };
        }

        const reservedAfter = reservedMinor - reservation.programAmountMinor;
        if (reservedAfter < 0n) {
          this.logger.error(
            JSON.stringify({
              programId: locked.id,
              reservationId: reservation.id,
              msg: 'Reserved total drifted below zero',
            }),
          );
          throw new DomainException(
            HttpStatus.INTERNAL_SERVER_ERROR,
            'INTERNAL',
            'Internal server error',
            INTERNAL_DETAIL,
          );
        }

        const released = await tx.reservation.update({
          where: { id: reservation.id },
          data: { status: 'RELEASED', releasedAt: this.clock() },
        });
        const updated = await tx.program.updateMany({
          where: { id: locked.id, version: Number(locked.version) },
          data: {
            reservedMinor: reservedAfter,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new VersionMismatchError();
        }
        await tx.capacityLedgerEntry.create({
          data: {
            id: randomUUID(),
            programId: locked.id,
            reservationId: released.id,
            type: 'RELEASE',
            reservedDeltaMinor: -reservation.programAmountMinor,
            reservedAfterMinor: reservedAfter,
            limitAfterMinor: creditLimitMinor,
            actorSubject: input.actorSubject,
            correlationId: input.correlationId,
            metadata: {},
          },
        });
        const body = presentReservation(
          released,
          locked.currency,
          creditLimitMinor - reservedAfter,
        );
        await tx.idempotencyRecord.create({
          data: idempotencyData(input, HttpStatus.OK, body),
        });
        return { status: HttpStatus.OK, body };
      },
      {
        timeout: 20_000,
        maxWait: 5_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  async applyLimitUpdate(input: ApplyLimitUpdate): Promise<LimitUpdateOutcome> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.writeLimitUpdate(input, true);
      } catch (error) {
        if (error instanceof TreasuryMessageError) {
          throw error;
        }
        if (isProgramConflict(error)) {
          try {
            return await this.writeLimitUpdate(input, false);
          } catch (retryError) {
            if (isInboxConflict(retryError)) {
              return 'duplicate';
            }
            if (isRetryable(retryError) && attempt < 2) {
              last = retryError;
              continue;
            }
            throw retryError;
          }
        }
        if (isInboxConflict(error)) {
          return 'duplicate';
        }
        if (isRetryable(error) && attempt < 2) {
          last = error;
          continue;
        }
        throw error;
      }
    }
    throw last;
  }

  private async writeLimitUpdate(
    input: ApplyLimitUpdate,
    createIfMissing: boolean,
  ): Promise<LimitUpdateOutcome> {
    return this.prisma.$transaction(
      async (tx) => {
        const seen = await tx.inboxMessage.findUnique({
          where: { eventId: input.eventId },
        });
        if (seen) {
          return 'duplicate';
        }
        if (createIfMissing) {
          const found = await tx.program.findUnique({
            where: { id: input.programId },
          });
          if (!found) {
            await tx.program.create({
              data: {
                id: input.programId,
                name: `Treasury ${input.programId}`,
                currency: input.currency,
                creditLimitMinor: 0n,
              },
            });
          }
        }

        const locked = await lockProgram(tx, input.programId);
        if (locked.currency !== input.currency) {
          throw new TreasuryMessageError(
            'CURRENCY_MISMATCH',
            `Program ${input.programId} currency is ${locked.currency}.`,
            input.eventId,
          );
        }

        const processedAt = this.clock();
        if (input.sequence <= asMinor(locked.limitSequence)) {
          await tx.inboxMessage.create({
            data: inboxData(
              input,
              'LIMIT_UPDATE',
              'IGNORED_STALE',
              processedAt,
            ),
          });
          return 'stale';
        }

        const creditLimitMinor = asMinor(locked.creditLimitMinor);
        const reservedMinor = asMinor(locked.reservedMinor);
        const changed =
          creditLimitMinor !== input.creditLimitMinor ||
          locked.status !== input.status;
        const updated = await tx.program.updateMany({
          where: { id: locked.id, version: Number(locked.version) },
          data: {
            creditLimitMinor: input.creditLimitMinor,
            status: input.status,
            limitSequence: input.sequence,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new VersionMismatchError();
        }
        if (changed) {
          await tx.capacityLedgerEntry.create({
            data: {
              id: randomUUID(),
              programId: locked.id,
              type: 'LIMIT_SET',
              reservedDeltaMinor: 0n,
              reservedAfterMinor: reservedMinor,
              limitAfterMinor: input.creditLimitMinor,
              actorSubject: 'treasury',
              correlationId: input.eventId,
              metadata: {
                previousCreditLimitMinor: formatMinor(creditLimitMinor),
                creditLimitMinor: formatMinor(input.creditLimitMinor),
                previousStatus: locked.status,
                status: input.status,
              },
            },
          });
        }
        await tx.inboxMessage.create({
          data: inboxData(input, 'LIMIT_UPDATE', 'APPLIED', processedAt),
        });
        return 'applied';
      },
      {
        timeout: 20_000,
        maxWait: 5_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  async applySnapshot(input: ApplySnapshot): Promise<LimitUpdateOutcome> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.writeSnapshot(input, true);
      } catch (error) {
        if (error instanceof TreasuryMessageError) {
          throw error;
        }
        if (isProgramConflict(error)) {
          try {
            return await this.writeSnapshot(input, false);
          } catch (retryError) {
            if (isInboxConflict(retryError)) {
              return 'duplicate';
            }
            if (isRetryable(retryError) && attempt < 2) {
              last = retryError;
              continue;
            }
            throw retryError;
          }
        }
        if (isInboxConflict(error)) {
          return 'duplicate';
        }
        if (isRetryable(error) && attempt < 2) {
          last = error;
          continue;
        }
        throw error;
      }
    }
    throw last;
  }

  private async writeSnapshot(
    input: ApplySnapshot,
    createIfMissing: boolean,
  ): Promise<LimitUpdateOutcome> {
    return this.prisma.$transaction(
      async (tx) => {
        const seen = await tx.inboxMessage.findUnique({
          where: { eventId: input.eventId },
        });
        if (seen) {
          return 'duplicate';
        }
        const existing = await tx.program.findUnique({
          where: { id: input.programId },
        });
        if (existing && existing.currency !== input.currency) {
          throw new TreasuryMessageError(
            'CURRENCY_MISMATCH',
            `Program ${input.programId} currency is ${existing.currency}.`,
            input.eventId,
          );
        }
        if (!existing && createIfMissing) {
          await tx.program.create({
            data: {
              id: input.programId,
              name: `Treasury ${input.programId}`,
              currency: input.currency,
              creditLimitMinor: 0n,
            },
          });
        }

        const locked = await lockProgram(tx, input.programId);
        if (input.sequence <= asMinor(locked.snapshotSequence)) {
          await tx.inboxMessage.create({
            data: inboxData(
              input,
              'RECONCILIATION',
              'IGNORED_STALE',
              this.clock(),
            ),
          });
          return 'stale';
        }

        const stored = await tx.reservation.findMany({
          where: { programId: locked.id },
        });
        const byId = new Map(
          stored.map((row) => [
            row.id,
            { id: row.id, programAmountMinor: row.programAmountMinor },
          ]),
        );
        const operations = reconcile(
          stored.map((row) => ({
            id: row.id,
            externalInvoiceId: row.externalInvoiceId,
            status: row.status,
            programAmountMinor: row.programAmountMinor,
            reservedAt: row.reservedAt,
            releasedAt: row.releasedAt,
          })),
          input.reservations,
          input.asOf,
        );
        let running = stored
          .filter((row) => row.status === 'ACTIVE')
          .reduce((total, row) => total + row.programAmountMinor, 0n);

        const currentLimit = asMinor(locked.creditLimitMinor);
        const decision = resolveLimit(
          {
            sequence: asMinor(locked.limitSequence),
            creditLimitMinor: currentLimit,
            status: locked.status,
          },
          {
            sequence: input.limitSequence,
            creditLimitMinor: input.creditLimitMinor,
            status: input.status,
          },
        );
        const nextLimit =
          decision.action === 'apply'
            ? decision.creditLimitMinor
            : currentLimit;
        const nextStatus =
          decision.action === 'apply' ? decision.status : locked.status;
        const nextLimitSequence =
          decision.action === 'apply'
            ? decision.sequence
            : asMinor(locked.limitSequence);

        for (const operation of operations) {
          running = await this.applyReservationOp(tx, {
            operation,
            byId,
            running,
            programId: locked.id,
            programCurrency: locked.currency,
            asOf: input.asOf,
            eventId: input.eventId,
            limitAfterMinor: nextLimit,
          });
        }

        const limitChanged =
          nextLimit !== currentLimit || nextStatus !== locked.status;
        if (limitChanged) {
          await tx.capacityLedgerEntry.create({
            data: {
              id: randomUUID(),
              programId: locked.id,
              type: 'LIMIT_SET',
              reservedDeltaMinor: 0n,
              reservedAfterMinor: running,
              limitAfterMinor: nextLimit,
              actorSubject: 'treasury',
              correlationId: input.eventId,
              metadata: {
                previousCreditLimitMinor: formatMinor(currentLimit),
                creditLimitMinor: formatMinor(nextLimit),
                previousStatus: locked.status,
                status: nextStatus,
              },
            },
          });
        }

        const active = await tx.reservation.findMany({
          where: { programId: locked.id, status: 'ACTIVE' },
          select: { programAmountMinor: true },
        });
        const sum = active.reduce(
          (total, row) => total + row.programAmountMinor,
          0n,
        );
        if (sum !== running) {
          throw new TreasuryMessageError(
            'INTERNAL',
            'Snapshot overlay did not match the reserved total.',
            input.eventId,
          );
        }

        const updated = await tx.program.updateMany({
          where: { id: locked.id, version: Number(locked.version) },
          data: {
            creditLimitMinor: nextLimit,
            status: nextStatus,
            limitSequence: nextLimitSequence,
            reservedMinor: running,
            snapshotSequence: input.sequence,
            snapshotAsOf: input.asOf,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new VersionMismatchError();
        }
        await tx.inboxMessage.create({
          data: inboxData(input, 'RECONCILIATION', 'APPLIED', this.clock()),
        });
        return 'applied';
      },
      {
        timeout: 20_000,
        maxWait: 5_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  private async applyReservationOp(
    tx: Prisma.TransactionClient,
    input: {
      operation: ReturnType<typeof reconcile>[number];
      byId: Map<string, { id: string; programAmountMinor: bigint }>;
      running: bigint;
      programId: string;
      programCurrency: string;
      asOf: Date;
      eventId: string;
      limitAfterMinor: bigint;
    },
  ): Promise<bigint> {
    const operation = input.operation;
    if (operation.kind === 'insert') {
      const source = treasurySource(
        input.programCurrency,
        operation.row.programAmountMinor,
        operation.row.source,
      );
      const created = await tx.reservation.create({
        data: {
          id: randomUUID(),
          programId: input.programId,
          externalInvoiceId: operation.row.externalInvoiceId,
          status: 'ACTIVE',
          origin: 'TREASURY',
          sourceAmountMinor: source.sourceAmountMinor,
          sourceCurrency: source.sourceCurrency,
          programAmountMinor: operation.row.programAmountMinor,
          ...identityFx(input.asOf),
          reservedAt: input.asOf,
        },
      });
      const running = input.running + operation.row.programAmountMinor;
      await this.writeSnapshotLedger(tx, {
        programId: input.programId,
        reservationId: created.id,
        type: 'RESERVE',
        delta: operation.row.programAmountMinor,
        running,
        limitAfterMinor: input.limitAfterMinor,
        eventId: input.eventId,
        metadata: {},
      });
      return running;
    }

    const current = input.byId.get(operation.id);
    if (!current) {
      throw new TreasuryMessageError(
        'INTERNAL',
        'Snapshot overlay did not match the reserved total.',
        input.eventId,
      );
    }
    if (operation.kind === 'release') {
      await tx.reservation.update({
        where: { id: current.id },
        data: { status: 'RELEASED', releasedAt: input.asOf },
      });
      const running = input.running - current.programAmountMinor;
      await this.writeSnapshotLedger(tx, {
        programId: input.programId,
        reservationId: current.id,
        type: 'RELEASE',
        delta: -current.programAmountMinor,
        running,
        limitAfterMinor: input.limitAfterMinor,
        eventId: input.eventId,
        metadata: {},
      });
      return running;
    }
    if (operation.kind === 'adjust') {
      await tx.reservation.update({
        where: { id: current.id },
        data: {
          programAmountMinor: operation.programAmountMinor,
          ...sourceReplacement(operation.source, input.asOf),
        },
      });
      const delta = operation.programAmountMinor - current.programAmountMinor;
      const running = input.running + delta;
      await this.writeSnapshotLedger(tx, {
        programId: input.programId,
        reservationId: current.id,
        type: 'ADJUST',
        delta,
        running,
        limitAfterMinor: input.limitAfterMinor,
        eventId: input.eventId,
        metadata: {
          previousProgramAmountMinor: formatMinor(current.programAmountMinor),
          programAmountMinor: formatMinor(operation.programAmountMinor),
        },
      });
      return running;
    }

    const source = treasurySource(
      input.programCurrency,
      operation.programAmountMinor,
      operation.source,
    );
    await tx.reservation.update({
      where: { id: current.id },
      data: {
        status: 'ACTIVE',
        programAmountMinor: operation.programAmountMinor,
        reservedAt: input.asOf,
        releasedAt: null,
        ...(operation.source
          ? {
              sourceAmountMinor: source.sourceAmountMinor,
              sourceCurrency: source.sourceCurrency,
              ...identityFx(input.asOf),
            }
          : {}),
      },
    });
    const running = input.running + operation.programAmountMinor;
    await this.writeSnapshotLedger(tx, {
      programId: input.programId,
      reservationId: current.id,
      type: 'RESERVE',
      delta: operation.programAmountMinor,
      running,
      limitAfterMinor: input.limitAfterMinor,
      eventId: input.eventId,
      metadata: {},
    });
    return running;
  }

  private async writeSnapshotLedger(
    tx: Prisma.TransactionClient,
    input: {
      programId: string;
      reservationId: string;
      type: 'RESERVE' | 'RELEASE' | 'ADJUST';
      delta: bigint;
      running: bigint;
      limitAfterMinor: bigint;
      eventId: string;
      metadata: Prisma.InputJsonValue;
    },
  ): Promise<void> {
    await tx.capacityLedgerEntry.create({
      data: {
        id: randomUUID(),
        programId: input.programId,
        reservationId: input.reservationId,
        type: input.type,
        reservedDeltaMinor: input.delta,
        reservedAfterMinor: input.running,
        limitAfterMinor: input.limitAfterMinor,
        actorSubject: 'treasury',
        correlationId: input.eventId,
        metadata: input.metadata,
      },
    });
  }
}

class VersionMismatchError extends Error {
  constructor() {
    super('program version mismatch');
  }
}

function idempotencyWhere(input: IdempotentCall): {
  actorSubject: string;
  method: string;
  path: string;
  key: string;
} {
  return {
    actorSubject: input.actorSubject,
    method: input.method,
    path: input.path,
    key: input.idempotencyKey,
  };
}

function replyFromRecord(
  existing: {
    requestHash: string;
    responseStatus: number;
    responseBody: unknown;
  },
  requestHash: string,
): StoredResponse {
  if (existing.requestHash !== requestHash) {
    throw new DomainException(
      HttpStatus.CONFLICT,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency conflict',
      'Idempotency-Key was already used with a different request.',
    );
  }
  return {
    status: existing.responseStatus,
    body: existing.responseBody as ReservationView,
  };
}

async function lockProgram(
  tx: Prisma.TransactionClient,
  programId: string,
): Promise<LockedProgram> {
  const rows = await tx.$queryRaw<LockedProgram[]>`
    SELECT id,
           currency,
           credit_limit_minor AS "creditLimitMinor",
           reserved_minor AS "reservedMinor",
           status,
           limit_sequence AS "limitSequence",
           snapshot_sequence AS "snapshotSequence",
           version
    FROM programs
    WHERE id = CAST(${programId} AS uuid)
    FOR UPDATE
  `;
  const locked = rows[0];
  if (!locked) {
    throw new DomainException(
      HttpStatus.NOT_FOUND,
      'NOT_FOUND',
      'Not found',
      `Program ${programId} was not found.`,
    );
  }
  return locked;
}

function idempotencyData(
  input: IdempotentCall,
  responseStatus: number,
  body: ReservationView,
): {
  id: string;
  actorSubject: string;
  key: string;
  method: string;
  path: string;
  requestHash: string;
  responseStatus: number;
  responseBody: ReservationView;
} {
  return {
    id: randomUUID(),
    actorSubject: input.actorSubject,
    key: input.idempotencyKey,
    method: input.method,
    path: input.path,
    requestHash: input.requestHash,
    responseStatus,
    responseBody: body,
  };
}

function missingReservation(id: string): DomainException {
  return new DomainException(
    HttpStatus.NOT_FOUND,
    'NOT_FOUND',
    'Not found',
    `Reservation ${id} was not found.`,
  );
}

function asMinor(value: bigint | number | string): bigint {
  return typeof value === 'bigint' ? value : BigInt(value);
}

function knownCurrency(code: string): string {
  try {
    return assertCurrency(code);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown currency';
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Validation error',
      detail,
    );
  }
}

function notActive(programId: string): DomainException {
  return new DomainException(
    HttpStatus.CONFLICT,
    'PROGRAM_NOT_ACTIVE',
    'Program not active',
    `Program ${programId} is not active.`,
  );
}

function invoiceReserved(
  programId: string,
  externalInvoiceId: string,
): DomainException {
  return new DomainException(
    HttpStatus.CONFLICT,
    'INVOICE_ALREADY_RESERVED',
    'Invoice already reserved',
    `Invoice ${externalInvoiceId} is already reserved on program ${programId}.`,
  );
}

function insufficient(
  programId: string,
  available: bigint,
  needed: bigint,
): DomainException {
  return new DomainException(
    HttpStatus.CONFLICT,
    'INSUFFICIENT_CAPACITY',
    'Insufficient capacity',
    `Program ${programId} has ${formatMinor(available)} minor units available, reservation needs ${formatMinor(needed)}.`,
  );
}

function identityFx(asOf: Date): {
  fxNumerator: bigint;
  fxDenominator: bigint;
  fxAsOf: Date;
} {
  return {
    fxNumerator: RATE_SCALE,
    fxDenominator: RATE_SCALE,
    fxAsOf: asOf,
  };
}

function treasurySource(
  programCurrency: string,
  programAmountMinor: bigint,
  source: SourceWrite | undefined,
): { sourceAmountMinor: bigint; sourceCurrency: string } {
  return {
    sourceAmountMinor: source?.sourceAmountMinor ?? programAmountMinor,
    sourceCurrency: source?.sourceCurrency ?? programCurrency,
  };
}

function sourceReplacement(
  source: SourceWrite | undefined,
  asOf: Date,
): {
  sourceAmountMinor?: bigint;
  sourceCurrency?: string;
  fxNumerator?: bigint;
  fxDenominator?: bigint;
  fxAsOf?: Date;
} {
  if (!source) {
    return {};
  }
  return {
    sourceAmountMinor: source.sourceAmountMinor,
    sourceCurrency: source.sourceCurrency,
    ...identityFx(asOf),
  };
}

function inboxData(
  input: {
    eventId: string;
    topic: string;
    sequence: bigint;
    programId: string;
    payload: Prisma.InputJsonValue;
  },
  eventType: 'LIMIT_UPDATE' | 'RECONCILIATION',
  status: 'APPLIED' | 'IGNORED_STALE',
  processedAt: Date,
): Prisma.InboxMessageUncheckedCreateInput {
  return {
    eventId: input.eventId,
    topic: input.topic,
    eventType,
    sequence: input.sequence,
    programId: input.programId,
    status,
    payload: input.payload,
    processedAt,
  };
}

function uniqueModel(error: unknown): string {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return '';
  }
  const model =
    typeof error.meta?.modelName === 'string' ? error.meta.modelName : '';
  const rawTarget = error.meta?.target;
  const target = Array.isArray(rawTarget)
    ? rawTarget
        .filter((item): item is string => typeof item === 'string')
        .join(' ')
    : typeof rawTarget === 'string'
      ? rawTarget
      : '';
  return `${model} ${target}`;
}

function isProgramConflict(error: unknown): boolean {
  const text = uniqueModel(error);
  return text.includes('Program') && !text.includes('Reservation');
}

function isInboxConflict(error: unknown): boolean {
  const text = uniqueModel(error);
  return (
    text.includes('Inbox') ||
    text.includes('eventId') ||
    text.includes('event_id')
  );
}

function uniqueKind(error: unknown): 'idempotency' | 'invoice' | undefined {
  const text = uniqueModel(error);
  if (!text) {
    return undefined;
  }
  if (
    text.includes('Idempotency') ||
    text.includes('idempotency') ||
    text.includes('actorSubject') ||
    text.includes('actor_subject')
  ) {
    return 'idempotency';
  }
  if (
    text.includes('Reservation') ||
    text.includes('externalInvoice') ||
    text.includes('external_invoice')
  ) {
    return 'invoice';
  }
  return undefined;
}

function isRetryable(error: unknown): boolean {
  if (error instanceof VersionMismatchError) {
    return true;
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  ) {
    return true;
  }
  return postgresCode(error) === '40P01' || postgresCode(error) === '40001';
}

function postgresCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  if (
    'code' in error &&
    typeof error.code === 'string' &&
    /^\d/.test(error.code)
  ) {
    return error.code;
  }
  if (
    'meta' in error &&
    error.meta &&
    typeof error.meta === 'object' &&
    'code' in error.meta &&
    typeof error.meta.code === 'string'
  ) {
    return error.meta.code;
  }
  return undefined;
}
