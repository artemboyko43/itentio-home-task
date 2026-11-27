import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { formatMinor, RATE_SCALE } from '../common/money/money';
import {
  reconcile,
  resolveLimit,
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
      decision.action === 'apply' ? decision.creditLimitMinor : currentLimit;
    const nextStatus =
      decision.action === 'apply' ? decision.status : locked.status;
    const nextLimitSequence =
      decision.action === 'apply'
        ? decision.sequence
        : asMinor(locked.limitSequence);

    for (const operation of operations) {
      running = await applyReservationOp(tx, {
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
    await saveInbox(
      tx,
      inboxData(input, 'RECONCILIATION', 'APPLIED', ctx.clock()),
      inbox,
    );
    return 'applied';
  }, capacityTransaction);
}

async function applyReservationOp(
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
    await writeSnapshotLedger(tx, {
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
    await writeSnapshotLedger(tx, {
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
    await writeSnapshotLedger(tx, {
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
  await writeSnapshotLedger(tx, {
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

async function writeSnapshotLedger(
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

function watermarkMovedBackwards(stored: Date | null, incoming: Date): boolean {
  return stored !== null && incoming.getTime() < stored.getTime();
}
