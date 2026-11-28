import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AccountStore,
  AccountTx,
  IdempotencyKey,
  InboxClaim,
  InboxRecord,
  LockedProgram,
  ProgramChanges,
  ProgramCursor,
  ReservationCursor,
  SavedReply,
} from '../../application/ports/account-store';
import type { ReservationView } from '../../application/views';
import type { SnapshotPlan } from '../../domain/reconciliation/snapshot-plan';
import type {
  InboxStatus,
  LedgerEntry,
  NewLedgerEntry,
  NewReservation,
  Program,
  Reservation,
} from '../../domain/records';
import { PrismaService } from './prisma.service';
import { toStoreError } from './prisma-errors';
import { storableJson, storableText } from './storable-json';

// Read committed is enough: the row lock is what protects the balance.
const TRANSACTION = {
  timeout: 20_000,
  maxWait: 5_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
} as const;

// Rows per statement. 1000 rows stays far below the Postgres limit of 65535
// bind parameters, and a 5000-row snapshot becomes a handful of statements.
const BATCH_SIZE = 1000;

// The Postgres side of the account. All SQL lives here.
@Injectable()
export class PrismaAccountStore implements AccountStore {
  constructor(private readonly prisma: PrismaService) {}

  inTransaction<T>(work: (tx: AccountTx) => Promise<T>): Promise<T> {
    return mapped(() =>
      this.prisma.$transaction(
        (client) => work(new PrismaAccountTx(client)),
        TRANSACTION,
      ),
    );
  }

  findProgram(programId: string): Promise<Program | null> {
    return mapped(() =>
      this.prisma.program.findUnique({ where: { id: programId } }),
    );
  }

  findReservation(reservationId: string): Promise<Reservation | null> {
    return mapped(() =>
      this.prisma.reservation.findUnique({ where: { id: reservationId } }),
    );
  }

  findReservationWithProgram(
    reservationId: string,
  ): Promise<{ reservation: Reservation; program: Program } | null> {
    return mapped(async () => {
      const row = await this.prisma.reservation.findUnique({
        where: { id: reservationId },
        include: { program: true },
      });
      if (!row) {
        return null;
      }
      const { program, ...reservation } = row;
      return { reservation, program };
    });
  }

  findSavedReply(key: IdempotencyKey): Promise<SavedReply | null> {
    return mapped(() => readReply(this.prisma, key));
  }

  pagePrograms(query: {
    after?: ProgramCursor;
    take: number;
  }): Promise<{ program: Program; cursorCreatedAt: string }[]> {
    return mapped(async () => {
      const cursorFilter = query.after
        ? Prisma.sql`WHERE (
            created_at < CAST(${query.after.createdAt} AS timestamptz)
            OR (
              created_at = CAST(${query.after.createdAt} AS timestamptz)
              AND id < CAST(${query.after.id} AS uuid)
            )
          )`
        : Prisma.empty;
      const keys = await this.prisma.$queryRaw<
        { id: string; createdAt: string }[]
      >`
        SELECT id,
               to_char(
                 created_at AT TIME ZONE 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
               ) AS "createdAt"
        FROM programs
        ${cursorFilter}
        ORDER BY created_at DESC, id DESC
        LIMIT ${query.take}
      `;
      const rows = await this.prisma.program.findMany({
        where: { id: { in: keys.map((key) => key.id) } },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return keys.flatMap((key) => {
        const program = byId.get(key.id);
        return program ? [{ program, cursorCreatedAt: key.createdAt }] : [];
      });
    });
  }

  pageReservations(query: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    after?: ReservationCursor;
    take: number;
  }): Promise<{ reservation: Reservation; cursorCreatedAt: string }[]> {
    return mapped(async () => {
      const statusFilter = query.status
        ? Prisma.sql`AND status::text = ${query.status}`
        : Prisma.empty;
      const cursorFilter = query.after
        ? Prisma.sql`AND (
            created_at < CAST(${query.after.createdAt} AS timestamptz)
            OR (
              created_at = CAST(${query.after.createdAt} AS timestamptz)
              AND id < CAST(${query.after.id} AS uuid)
            )
          )`
        : Prisma.empty;
      const keys = await this.prisma.$queryRaw<
        { id: string; createdAt: string }[]
      >`
        SELECT id,
               to_char(
                 created_at AT TIME ZONE 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
               ) AS "createdAt"
        FROM reservations
        WHERE program_id = CAST(${query.programId} AS uuid)
        ${statusFilter}
        ${cursorFilter}
        ORDER BY created_at DESC, id DESC
        LIMIT ${query.take}
      `;
      const rows = await this.prisma.reservation.findMany({
        where: { id: { in: keys.map((key) => key.id) } },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return keys.flatMap((key) => {
        const reservation = byId.get(key.id);
        return reservation
          ? [{ reservation, cursorCreatedAt: key.createdAt }]
          : [];
      });
    });
  }

  pageLedger(query: {
    programId: string;
    beforeSeq?: string;
    take: number;
  }): Promise<{ entry: LedgerEntry; seq: string; createdAt: string }[]> {
    return mapped(async () => {
      const cursorFilter = query.beforeSeq
        ? Prisma.sql`AND seq < CAST(${query.beforeSeq} AS bigint)`
        : Prisma.empty;
      const keys = await this.prisma.$queryRaw<
        { id: string; seq: string; createdAt: string }[]
      >`
        SELECT id,
               seq::text AS seq,
               to_char(
                 created_at AT TIME ZONE 'UTC',
                 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
               ) AS "createdAt"
        FROM capacity_ledger_entries
        WHERE program_id = CAST(${query.programId} AS uuid)
        ${cursorFilter}
        ORDER BY seq DESC
        LIMIT ${query.take}
      `;
      const rows = await this.prisma.capacityLedgerEntry.findMany({
        where: { id: { in: keys.map((key) => key.id) } },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return keys.flatMap((key) => {
        const entry = byId.get(key.id);
        return entry ? [{ entry, seq: key.seq, createdAt: key.createdAt }] : [];
      });
    });
  }

  findInbox(eventId: string): Promise<{ status: InboxStatus } | null> {
    return mapped(() =>
      this.prisma.inboxMessage.findUnique({
        where: { eventId },
        select: { status: true },
      }),
    );
  }

  recordFailedMessage(record: InboxRecord): Promise<void> {
    return mapped(async () => {
      await this.prisma.inboxMessage.create({ data: inboxRow(record) });
    });
  }

  ping(): Promise<void> {
    return mapped(async () => {
      await this.prisma.$queryRaw`SELECT 1`;
    });
  }
}

class PrismaAccountTx implements AccountTx {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async lockProgram(programId: string): Promise<LockedProgram | null> {
    const rows = await this.tx.$queryRaw<
      {
        id: string;
        currency: string;
        creditLimitMinor: bigint | number | string;
        reservedMinor: bigint | number | string;
        status: 'ACTIVE' | 'SUSPENDED';
        limitSequence: bigint | number | string;
        snapshotSequence: bigint | number | string;
        snapshotAsOf: Date | null;
        version: number | string;
      }[]
    >`
      SELECT id,
             currency,
             credit_limit_minor AS "creditLimitMinor",
             reserved_minor AS "reservedMinor",
             status,
             limit_sequence AS "limitSequence",
             snapshot_sequence AS "snapshotSequence",
             snapshot_as_of AS "snapshotAsOf",
             version
      FROM programs
      WHERE id = CAST(${programId} AS uuid)
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      currency: row.currency,
      creditLimitMinor: BigInt(row.creditLimitMinor),
      reservedMinor: BigInt(row.reservedMinor),
      status: row.status,
      limitSequence: BigInt(row.limitSequence),
      snapshotSequence: BigInt(row.snapshotSequence),
      snapshotAsOf: row.snapshotAsOf,
      version: Number(row.version),
    };
  }

  findProgram(programId: string): Promise<Program | null> {
    return this.tx.program.findUnique({ where: { id: programId } });
  }

  createProgram(program: {
    id: string;
    name: string;
    currency: string;
    creditLimitMinor: bigint;
  }): Promise<Program> {
    return this.tx.program.create({ data: program });
  }

  async updateProgram(
    programId: string,
    version: number,
    changes: ProgramChanges,
  ): Promise<boolean> {
    const updated = await this.tx.program.updateMany({
      where: { id: programId, version },
      data: { ...changes, version: { increment: 1 } },
    });
    return updated.count === 1;
  }

  findSavedReply(key: IdempotencyKey): Promise<SavedReply | null> {
    return readReply(this.tx, key);
  }

  async saveReply(key: IdempotencyKey, reply: SavedReply): Promise<void> {
    await this.tx.idempotencyRecord.create({
      data: {
        id: randomUUID(),
        actorSubject: key.actorSubject,
        key: key.key,
        method: key.method,
        path: key.path,
        requestHash: reply.requestHash,
        responseStatus: reply.outcome === 'created' ? 201 : 200,
        responseBody: reply.body,
      },
    });
  }

  findReservation(reservationId: string): Promise<Reservation | null> {
    return this.tx.reservation.findUnique({ where: { id: reservationId } });
  }

  findReservationByInvoice(
    programId: string,
    externalInvoiceId: string,
  ): Promise<Reservation | null> {
    return this.tx.reservation.findUnique({
      where: { programId_externalInvoiceId: { programId, externalInvoiceId } },
    });
  }

  insertReservation(reservation: NewReservation): Promise<Reservation> {
    return this.tx.reservation.create({ data: reservation });
  }

  markReleased(reservationId: string, releasedAt: Date): Promise<Reservation> {
    return this.tx.reservation.update({
      where: { id: reservationId },
      data: { status: 'RELEASED', releasedAt },
    });
  }

  async appendLedger(entries: readonly NewLedgerEntry[]): Promise<void> {
    // One INSERT per batch, in the order given, so seq follows that order.
    for (const rows of batches(entries)) {
      await this.tx.capacityLedgerEntry.createMany({ data: [...rows] });
    }
  }

  async lockInbox(eventId: string): Promise<InboxClaim> {
    const rows = await this.tx.$queryRaw<{ status: string }[]>`
      SELECT status::text AS status
      FROM inbox_messages
      WHERE event_id = ${eventId}
      FOR UPDATE
    `;
    const status = rows[0]?.status;
    if (!status) {
      return 'new';
    }
    return status === 'FAILED' ? 'failed' : 'duplicate';
  }

  async saveInbox(record: InboxRecord, claim: InboxClaim): Promise<void> {
    const row = inboxRow(record);
    if (claim === 'failed') {
      await this.tx.inboxMessage.update({
        where: { eventId: row.eventId },
        data: {
          topic: row.topic,
          eventType: row.eventType,
          sequence: row.sequence,
          programId: row.programId,
          status: row.status,
          error: null,
          payload: row.payload,
          processedAt: row.processedAt,
        },
      });
      return;
    }
    await this.tx.inboxMessage.create({ data: row });
  }

  loadSnapshotScope(
    programId: string,
    asOf: Date,
    externalInvoiceIds: readonly string[],
  ): Promise<Reservation[]> {
    return this.tx.reservation.findMany({
      where: {
        programId,
        OR: [
          { status: 'ACTIVE' },
          { releasedAt: { gt: asOf } },
          ...(externalInvoiceIds.length > 0
            ? [{ externalInvoiceId: { in: [...externalInvoiceIds] } }]
            : []),
        ],
      },
    });
  }

  async writeSnapshotPlan(plan: SnapshotPlan, asOf: Date): Promise<boolean> {
    for (const rows of batches(plan.inserts)) {
      await this.tx.reservation.createMany({ data: rows });
    }
    for (const ids of batches(plan.releases)) {
      const released = await this.tx.reservation.updateMany({
        where: { id: { in: ids }, status: 'ACTIVE' },
        data: { status: 'RELEASED', releasedAt: asOf },
      });
      if (released.count !== ids.length) {
        return false;
      }
    }
    for (const rows of batches(plan.updates)) {
      if ((await this.updateReservations(rows, asOf)) !== rows.length) {
        return false;
      }
    }
    await this.appendLedger(plan.ledger);
    return true;
  }

  async sumActive(programId: string): Promise<bigint> {
    const active = await this.tx.reservation.aggregate({
      where: { programId, status: 'ACTIVE' },
      _sum: { programAmountMinor: true },
    });
    return active._sum.programAmountMinor ?? 0n;
  }

  // One statement for every adjusted or reopened row in the batch.
  private updateReservations(
    rows: SnapshotPlan['updates'],
    asOf: Date,
  ): Promise<number> {
    const values = Prisma.join(
      rows.map(
        (row) => Prisma.sql`(
          CAST(${row.id} AS uuid),
          CAST(${row.programAmountMinor.toString()} AS bigint),
          CAST(${row.sourceAmountMinor.toString()} AS bigint),
          CAST(${row.sourceCurrency} AS varchar(3)),
          CAST(${row.fxNumerator.toString()} AS bigint),
          CAST(${row.fxDenominator.toString()} AS bigint),
          CAST(${row.fxAsOf.toISOString()} AS timestamptz),
          CAST(${row.reopen} AS boolean)
        )`,
      ),
    );
    return this.tx.$executeRaw`
      UPDATE reservations AS r
      SET program_amount_minor = v.program_amount_minor,
          source_amount_minor = v.source_amount_minor,
          source_currency = v.source_currency,
          fx_numerator = v.fx_numerator,
          fx_denominator = v.fx_denominator,
          fx_as_of = v.fx_as_of,
          status = CASE WHEN v.reopen THEN 'ACTIVE'::"ReservationStatus" ELSE r.status END,
          reserved_at = CASE WHEN v.reopen THEN CAST(${asOf.toISOString()} AS timestamptz) ELSE r.reserved_at END,
          released_at = CASE WHEN v.reopen THEN NULL ELSE r.released_at END,
          updated_at = now()
      FROM (VALUES ${values}) AS v(
        id,
        program_amount_minor,
        source_amount_minor,
        source_currency,
        fx_numerator,
        fx_denominator,
        fx_as_of,
        reopen
      )
      WHERE r.id = v.id
    `;
  }
}

async function readReply(
  client: Prisma.TransactionClient,
  key: IdempotencyKey,
): Promise<SavedReply | null> {
  const record = await client.idempotencyRecord.findUnique({
    where: {
      actorSubject_method_path_key: {
        actorSubject: key.actorSubject,
        method: key.method,
        path: key.path,
        key: key.key,
      },
    },
  });
  if (!record) {
    return null;
  }
  return {
    requestHash: record.requestHash,
    outcome: record.responseStatus === 201 ? 'created' : 'ok',
    body: record.responseBody as ReservationView,
  };
}

// Postgres cannot store U+0000 in text or jsonb, so it is dropped here.
function inboxRow(
  record: InboxRecord,
): Prisma.InboxMessageUncheckedCreateInput {
  return {
    eventId: record.eventId,
    topic: record.topic,
    eventType: record.eventType,
    sequence: record.sequence,
    programId: record.programId,
    status: record.status,
    error: record.error === undefined ? undefined : storableText(record.error),
    payload: storableJson(record.payload),
    processedAt: record.processedAt,
  };
}

function batches<T>(rows: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    result.push(rows.slice(start, start + BATCH_SIZE));
  }
  return result;
}

async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toStoreError(error);
  }
}
