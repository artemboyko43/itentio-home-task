import { HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DomainException } from '../common/errors/domain.exception';
import { INTERNAL_DETAIL } from '../common/errors/problem-details';
import type { FxQuote } from '../fx/fx-rate.provider';
import { presentReservation } from './reservation-view';
import type {
  ReleaseReservation,
  ReserveInvoice,
  StoredResponse,
} from './account.types';
import {
  asMinor,
  capacityTransaction,
  idempotencyData,
  idempotencyWhere,
  insufficient,
  invoiceReserved,
  isRetryable,
  lockProgram,
  missingReservation,
  notActive,
  replyFromRecord,
  retrying,
  uniqueKind,
  VersionMismatchError,
  type AccountContext,
} from './account.support';

export async function reserveInvoice(
  ctx: AccountContext,
  input: ReserveInvoice,
  quoted: FxQuote,
): Promise<StoredResponse> {
  return retrying(
    () => writeReserve(ctx, input, quoted),
    async (error, attempt) => {
      if (error instanceof DomainException) {
        throw error;
      }
      const kind = uniqueKind(error);
      if (kind === 'idempotency') {
        return readIdempotentReply(ctx, input);
      }
      if (kind === 'invoice') {
        throw invoiceReserved(input.programId, input.externalInvoiceId);
      }
      if (isRetryable(error) && attempt < 2) {
        return 'retry';
      }
      throw error;
    },
  );
}

export async function releaseReservation(
  ctx: AccountContext,
  input: ReleaseReservation,
): Promise<StoredResponse> {
  const preview = await ctx.prisma.reservation.findUnique({
    where: { id: input.reservationId },
  });
  if (!preview) {
    throw missingReservation(input.reservationId);
  }
  return retrying(
    () => writeRelease(ctx, input, preview.programId),
    async (error, attempt) => {
      if (error instanceof DomainException) {
        throw error;
      }
      if (uniqueKind(error) === 'idempotency') {
        return readIdempotentReply(ctx, input);
      }
      if (isRetryable(error) && attempt < 2) {
        return 'retry';
      }
      throw error;
    },
  );
}

export async function findSavedReply(
  ctx: AccountContext,
  input: ReserveInvoice,
): Promise<StoredResponse | null> {
  const existing = await ctx.prisma.idempotencyRecord.findUnique({
    where: { actorSubject_method_path_key: idempotencyWhere(input) },
  });
  return existing ? replyFromRecord(existing, input.requestHash) : null;
}

async function readIdempotentReply(
  ctx: AccountContext,
  input: ReserveInvoice | ReleaseReservation,
): Promise<StoredResponse> {
  const existing = await ctx.prisma.idempotencyRecord.findUnique({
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

async function writeReserve(
  ctx: AccountContext,
  input: ReserveInvoice,
  quoted: FxQuote,
): Promise<StoredResponse> {
  return ctx.prisma.$transaction(async (tx) => {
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

    const reservedAt = ctx.clock();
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
  }, capacityTransaction);
}

async function writeRelease(
  ctx: AccountContext,
  input: ReleaseReservation,
  programId: string,
): Promise<StoredResponse> {
  return ctx.prisma.$transaction(async (tx) => {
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
      ctx.logger.error(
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
      data: { status: 'RELEASED', releasedAt: ctx.clock() },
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
  }, capacityTransaction);
}
