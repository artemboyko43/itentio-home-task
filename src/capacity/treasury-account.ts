import { randomUUID } from 'node:crypto';
import { Prisma, type Reservation } from '@prisma/client';
import { currencyExponent } from '../common/money/currency';
import { formatMinor, impliedRate } from '../common/money/money';
import {
  reconcile,
  resolveLimit,
  type ReservationOp,
  type SourceWrite,
} from '../treasury/reconcile';
import { TreasuryMessageError } from '../treasury/treasury-message.error';
import type {
  ApplyLimitUpdate,
  ApplySnapshot,
  LimitUpdateOutcome,
} from './account.types';
import {
  asMinor,
  capacityTransaction,
  inboxData,
  lockInbox,
  lockProgram,
  saveInbox,
  VersionMismatchError,
  withTreasuryRetry,
  type AccountContext,
} from './account.support';

export function applyLimitUpdate(
  ctx: AccountContext,
  input: ApplyLimitUpdate,
): Promise<LimitUpdateOutcome> {
  return withTreasuryRetry((createIfMissing) =>
    writeLimitUpdate(ctx, input, createIfMissing),
  );
}

export function applySnapshot(
  ctx: AccountContext,
  input: ApplySnapshot,
): Promise<LimitUpdateOutcome> {
  return withTreasuryRetry((createIfMissing) =>
    writeSnapshot(ctx, input, createIfMissing),
  );
}

async function writeLimitUpdate(
  ctx: AccountContext,
  input: ApplyLimitUpdate,
  createIfMissing: boolean,
): Promise<LimitUpdateOutcome> {
  return ctx.prisma.$transaction(async (tx) => {
    const inbox = await lockInbox(tx, input.eventId);
    if (inbox === 'duplicate') {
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

    const processedAt = ctx.clock();
    if (input.sequence <= asMinor(locked.limitSequence)) {
      await saveInbox(
        tx,
        inboxData(input, 'LIMIT_UPDATE', 'IGNORED_STALE', processedAt),
        inbox,
      );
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
    await saveInbox(
      tx,
      inboxData(input, 'LIMIT_UPDATE', 'APPLIED', processedAt),
      inbox,
    );
    return 'applied';
  }, capacityTransaction);
}

async function writeSnapshot(
  ctx: AccountContext,
  input: ApplySnapshot,
  createIfMissing: boolean,
): Promise<LimitUpdateOutcome> {
  return ctx.prisma.$transaction(async (tx) => {
    const inbox = await lockInbox(tx, input.eventId);
    if (inbox === 'duplicate') {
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
    if (
      input.sequence <= asMinor(locked.snapshotSequence) ||
      watermarkMovedBackwards(locked.snapshotAsOf, input.asOf)
    ) {
      await saveInbox(
        tx,
        inboxData(input, 'RECONCILIATION', 'IGNORED_STALE', ctx.clock()),
        inbox,
      );
      return 'stale';
    }

    const invoiceIds = input.reservations.map((row) => row.externalInvoiceId);
    const stored = await tx.reservation.findMany({
      where: {
        programId: locked.id,
        OR: [
          { status: 'ACTIVE' },
          { releasedAt: { gt: input.asOf } },
          ...(invoiceIds.length > 0
            ? [{ externalInvoiceId: { in: invoiceIds } }]
            : []),
        ],
      },
    });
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
    const reservedBefore = stored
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
      decision.action === 'apply' ? decision.creditLimitMinor : currentLimit;
    const nextStatus =
      decision.action === 'apply' ? decision.status : locked.status;
    const nextLimitSequence =
      decision.action === 'apply'
        ? decision.sequence
        : asMinor(locked.limitSequence);

    const plan = planSnapshot({
      operations,
      stored: new Map(stored.map((row) => [row.id, row])),
      reservedBefore,
      programId: locked.id,
      programCurrency: locked.currency,
      asOf: input.asOf,
      eventId: input.eventId,
      limitAfterMinor: nextLimit,
    });

    // The limit row comes first, so every reservation row after it already
    // carries the limit that row set.
    const limitChanged =
      nextLimit !== currentLimit || nextStatus !== locked.status;
    const ledger: Prisma.CapacityLedgerEntryCreateManyInput[] = [];
    if (limitChanged) {
      ledger.push({
        id: randomUUID(),
        programId: locked.id,
        type: 'LIMIT_SET',
        reservedDeltaMinor: 0n,
        reservedAfterMinor: reservedBefore,
        limitAfterMinor: nextLimit,
        actorSubject: 'treasury',
        correlationId: input.eventId,
        metadata: {
          previousCreditLimitMinor: formatMinor(currentLimit),
          creditLimitMinor: formatMinor(nextLimit),
          previousStatus: locked.status,
          status: nextStatus,
        },
      });
    }
    ledger.push(...plan.ledger);

    await writePlan(tx, plan, ledger, input);

    const active = await tx.reservation.aggregate({
      where: { programId: locked.id, status: 'ACTIVE' },
      _sum: { programAmountMinor: true },
    });
    if ((active._sum.programAmountMinor ?? 0n) !== plan.reservedAfter) {
      throw overlayMismatch(input.eventId);
    }

    const updated = await tx.program.updateMany({
      where: { id: locked.id, version: Number(locked.version) },
      data: {
        creditLimitMinor: nextLimit,
        status: nextStatus,
        limitSequence: nextLimitSequence,
        reservedMinor: plan.reservedAfter,
        snapshotSequence: input.sequence,
        snapshotAsOf: input.asOf,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      throw new VersionMismatchError();
    }
    await saveInbox(
      tx,
      inboxData(input, 'RECONCILIATION', 'APPLIED', ctx.clock()),
      inbox,
    );
    return 'applied';
  }, capacityTransaction);
}

// Rows per statement. 1000 rows stays far below the Postgres limit of 65535
// bind parameters, and a 5000-row snapshot becomes a handful of statements.
const BATCH_SIZE = 1000;

type ReservationUpdate = {
  id: string;
  programAmountMinor: bigint;
  sourceAmountMinor: bigint;
  sourceCurrency: string;
  fxNumerator: bigint;
  fxDenominator: bigint;
  fxAsOf: Date;
  reopen: boolean;
};

type SnapshotPlan = {
  inserts: Prisma.ReservationCreateManyInput[];
  releases: string[];
  updates: ReservationUpdate[];
  ledger: Prisma.CapacityLedgerEntryCreateManyInput[];
  reservedAfter: bigint;
};

function planSnapshot(input: {
  operations: ReservationOp[];
  stored: Map<string, Reservation>;
  reservedBefore: bigint;
  programId: string;
  programCurrency: string;
  asOf: Date;
  eventId: string;
  limitAfterMinor: bigint;
}): SnapshotPlan {
  const plan: SnapshotPlan = {
    inserts: [],
    releases: [],
    updates: [],
    ledger: [],
    reservedAfter: input.reservedBefore,
  };
  const ledgerRow = (
    reservationId: string,
    type: 'RESERVE' | 'RELEASE' | 'ADJUST',
    delta: bigint,
    metadata: Prisma.InputJsonValue = {},
  ): void => {
    plan.reservedAfter += delta;
    plan.ledger.push({
      id: randomUUID(),
      programId: input.programId,
      reservationId,
      type,
      reservedDeltaMinor: delta,
      reservedAfterMinor: plan.reservedAfter,
      limitAfterMinor: input.limitAfterMinor,
      actorSubject: 'treasury',
      correlationId: input.eventId,
      metadata,
    });
  };

  for (const operation of input.operations) {
    if (operation.kind === 'insert') {
      const source = operation.row.source ?? {
        sourceAmountMinor: operation.row.programAmountMinor,
        sourceCurrency: input.programCurrency,
      };
      const fx = treasuryRate(
        source,
        operation.row.programAmountMinor,
        input.programCurrency,
        input.eventId,
      );
      const id = randomUUID();
      plan.inserts.push({
        id,
        programId: input.programId,
        externalInvoiceId: operation.row.externalInvoiceId,
        status: 'ACTIVE',
        origin: 'TREASURY',
        sourceAmountMinor: source.sourceAmountMinor,
        sourceCurrency: source.sourceCurrency,
        programAmountMinor: operation.row.programAmountMinor,
        fxNumerator: fx.numerator,
        fxDenominator: fx.denominator,
        fxAsOf: input.asOf,
        reservedAt: input.asOf,
      });
      ledgerRow(id, 'RESERVE', operation.row.programAmountMinor);
      continue;
    }

    const current = input.stored.get(operation.id);
    if (!current) {
      throw overlayMismatch(input.eventId);
    }
    if (operation.kind === 'release') {
      plan.releases.push(current.id);
      ledgerRow(current.id, 'RELEASE', -current.programAmountMinor);
      continue;
    }

    const update = treasuryUpdate(
      current,
      operation.programAmountMinor,
      operation.source,
      operation.kind === 'reopen',
      input,
    );
    plan.updates.push(update);
    if (operation.kind === 'adjust') {
      ledgerRow(
        current.id,
        'ADJUST',
        operation.programAmountMinor - current.programAmountMinor,
        {
          previousProgramAmountMinor: formatMinor(current.programAmountMinor),
          programAmountMinor: formatMinor(operation.programAmountMinor),
        },
      );
    } else {
      ledgerRow(current.id, 'RESERVE', operation.programAmountMinor);
    }
  }
  return plan;
}

// Treasury sets the program amount. When it changes, or treasury names the
// source, the stored rate becomes the ratio of the two amounts, dated asOf,
// so source times rate gives the program amount again. A reopen at the same
// amount keeps the rate that was quoted.
function treasuryUpdate(
  current: Reservation,
  programAmountMinor: bigint,
  source: SourceWrite | undefined,
  reopen: boolean,
  input: { programCurrency: string; asOf: Date; eventId: string },
): ReservationUpdate {
  const keepRate =
    source === undefined && programAmountMinor === current.programAmountMinor;
  const nextSource = source ?? {
    sourceAmountMinor: current.sourceAmountMinor,
    sourceCurrency: current.sourceCurrency,
  };
  const fx = keepRate
    ? {
        numerator: current.fxNumerator,
        denominator: current.fxDenominator,
        asOf: current.fxAsOf,
      }
    : {
        ...treasuryRate(
          nextSource,
          programAmountMinor,
          input.programCurrency,
          input.eventId,
        ),
        asOf: input.asOf,
      };
  return {
    id: current.id,
    programAmountMinor,
    sourceAmountMinor: nextSource.sourceAmountMinor,
    sourceCurrency: nextSource.sourceCurrency,
    fxNumerator: fx.numerator,
    fxDenominator: fx.denominator,
    fxAsOf: fx.asOf,
    reopen,
  };
}

function treasuryRate(
  source: SourceWrite,
  programAmountMinor: bigint,
  programCurrency: string,
  eventId: string,
): { numerator: bigint; denominator: bigint } {
  try {
    return impliedRate(
      source.sourceAmountMinor,
      currencyExponent(source.sourceCurrency),
      programAmountMinor,
      currencyExponent(programCurrency),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Rate is invalid';
    throw new TreasuryMessageError('VALIDATION_ERROR', detail, eventId);
  }
}

async function writePlan(
  tx: Prisma.TransactionClient,
  plan: SnapshotPlan,
  ledger: Prisma.CapacityLedgerEntryCreateManyInput[],
  input: ApplySnapshot,
): Promise<void> {
  for (const rows of batches(plan.inserts)) {
    await tx.reservation.createMany({ data: rows });
  }
  for (const ids of batches(plan.releases)) {
    const released = await tx.reservation.updateMany({
      where: { id: { in: ids }, status: 'ACTIVE' },
      data: { status: 'RELEASED', releasedAt: input.asOf },
    });
    if (released.count !== ids.length) {
      throw overlayMismatch(input.eventId);
    }
  }
  for (const rows of batches(plan.updates)) {
    const changed = await updateReservations(tx, rows, input.asOf);
    if (changed !== rows.length) {
      throw overlayMismatch(input.eventId);
    }
  }
  // One INSERT per batch, in plan order, so seq follows the order the rows
  // were planned in.
  for (const rows of batches(ledger)) {
    await tx.capacityLedgerEntry.createMany({ data: rows });
  }
}

function updateReservations(
  tx: Prisma.TransactionClient,
  rows: ReservationUpdate[],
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
  return tx.$executeRaw`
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

function batches<T>(rows: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    result.push(rows.slice(start, start + BATCH_SIZE));
  }
  return result;
}

function overlayMismatch(eventId: string): TreasuryMessageError {
  return new TreasuryMessageError(
    'INTERNAL',
    'Snapshot overlay did not match the reserved total.',
    eventId,
  );
}

function watermarkMovedBackwards(stored: Date | null, incoming: Date): boolean {
  return stored !== null && incoming.getTime() < stored.getTime();
}
