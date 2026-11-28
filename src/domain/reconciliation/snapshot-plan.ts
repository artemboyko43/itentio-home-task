import { TreasuryMessageError } from '../errors';
import { currencyExponent } from '../money/currency';
import { formatMinor, impliedRate } from '../money/money';
import type { ProgramStatus } from '../records';
import type {
  JsonValue,
  NewLedgerEntry,
  NewReservation,
  Reservation,
} from '../records';
import {
  reconcile,
  resolveLimit,
  type ReservationOp,
  type SnapshotReservation,
  type SourceWrite,
} from './reconcile';

// A reservation that treasury changed in place: an adjusted amount, or a
// released invoice that is open again.
export type ReservationUpdate = {
  id: string;
  programAmountMinor: bigint;
  sourceAmountMinor: bigint;
  sourceCurrency: string;
  fxNumerator: bigint;
  fxDenominator: bigint;
  fxAsOf: Date;
  reopen: boolean;
};

export type SnapshotPlan = {
  inserts: NewReservation[];
  releases: string[];
  updates: ReservationUpdate[];
  // In the order they must be written. A LIMIT_SET comes first.
  ledger: NewLedgerEntry[];
  reservedAfter: bigint;
  program: {
    creditLimitMinor: bigint;
    status: ProgramStatus;
    limitSequence: bigint;
  };
};

export type LockedSnapshotProgram = {
  id: string;
  currency: string;
  creditLimitMinor: bigint;
  status: ProgramStatus;
  limitSequence: bigint;
  snapshotSequence: bigint;
  snapshotAsOf: Date | null;
};

export type IncomingSnapshot = {
  eventId: string;
  sequence: bigint;
  asOf: Date;
  creditLimitMinor: bigint;
  limitSequence: bigint;
  status: ProgramStatus;
  reservations: SnapshotReservation[];
};

// A snapshot that is not newer, or that would move asOf back, changes nothing.
export function isStaleSnapshot(
  program: LockedSnapshotProgram,
  snapshot: { sequence: bigint; asOf: Date },
): boolean {
  return (
    snapshot.sequence <= program.snapshotSequence ||
    (program.snapshotAsOf !== null &&
      snapshot.asOf.getTime() < program.snapshotAsOf.getTime())
  );
}

// Everything a snapshot changes, worked out before anything is written.
// `stored` holds the active rows, the rows released after asOf, and the rows
// the snapshot names.
export function planSnapshot(input: {
  program: LockedSnapshotProgram;
  stored: readonly Reservation[];
  snapshot: IncomingSnapshot;
  newId: () => string;
}): SnapshotPlan {
  const { program, snapshot, newId } = input;
  const operations = reconcile(
    input.stored.map((row) => ({
      id: row.id,
      externalInvoiceId: row.externalInvoiceId,
      status: row.status,
      programAmountMinor: row.programAmountMinor,
      reservedAt: row.reservedAt,
      releasedAt: row.releasedAt,
    })),
    snapshot.reservations,
    snapshot.asOf,
  );
  const reservedBefore = input.stored
    .filter((row) => row.status === 'ACTIVE')
    .reduce((total, row) => total + row.programAmountMinor, 0n);

  const decision = resolveLimit(
    {
      sequence: program.limitSequence,
      creditLimitMinor: program.creditLimitMinor,
      status: program.status,
    },
    {
      sequence: snapshot.limitSequence,
      creditLimitMinor: snapshot.creditLimitMinor,
      status: snapshot.status,
    },
  );
  const next =
    decision.action === 'apply'
      ? {
          creditLimitMinor: decision.creditLimitMinor,
          status: decision.status,
          limitSequence: decision.sequence,
        }
      : {
          creditLimitMinor: program.creditLimitMinor,
          status: program.status,
          limitSequence: program.limitSequence,
        };

  const plan: SnapshotPlan = {
    inserts: [],
    releases: [],
    updates: [],
    ledger: [],
    reservedAfter: reservedBefore,
    program: next,
  };

  // The limit row comes first, so every reservation row after it already
  // carries the limit that row set.
  if (
    next.creditLimitMinor !== program.creditLimitMinor ||
    next.status !== program.status
  ) {
    plan.ledger.push({
      id: newId(),
      programId: program.id,
      type: 'LIMIT_SET',
      reservedDeltaMinor: 0n,
      reservedAfterMinor: reservedBefore,
      limitAfterMinor: next.creditLimitMinor,
      actorSubject: 'treasury',
      correlationId: snapshot.eventId,
      metadata: {
        previousCreditLimitMinor: formatMinor(program.creditLimitMinor),
        creditLimitMinor: formatMinor(next.creditLimitMinor),
        previousStatus: program.status,
        status: next.status,
      },
    });
  }

  const stored = new Map(input.stored.map((row) => [row.id, row]));
  const ledgerRow = (
    reservationId: string,
    type: 'RESERVE' | 'RELEASE' | 'ADJUST',
    delta: bigint,
    metadata: { [key: string]: JsonValue } = {},
  ): void => {
    plan.reservedAfter += delta;
    plan.ledger.push({
      id: newId(),
      programId: program.id,
      reservationId,
      type,
      reservedDeltaMinor: delta,
      reservedAfterMinor: plan.reservedAfter,
      limitAfterMinor: next.creditLimitMinor,
      actorSubject: 'treasury',
      correlationId: snapshot.eventId,
      metadata,
    });
  };

  for (const operation of operations) {
    if (operation.kind === 'insert') {
      const source = operation.row.source ?? {
        sourceAmountMinor: operation.row.programAmountMinor,
        sourceCurrency: program.currency,
      };
      const fx = treasuryRate(
        source,
        operation.row.programAmountMinor,
        program.currency,
        snapshot.eventId,
      );
      const id = newId();
      plan.inserts.push({
        id,
        programId: program.id,
        externalInvoiceId: operation.row.externalInvoiceId,
        status: 'ACTIVE',
        origin: 'TREASURY',
        sourceAmountMinor: source.sourceAmountMinor,
        sourceCurrency: source.sourceCurrency,
        programAmountMinor: operation.row.programAmountMinor,
        fxNumerator: fx.numerator,
        fxDenominator: fx.denominator,
        fxAsOf: snapshot.asOf,
        reservedAt: snapshot.asOf,
      });
      ledgerRow(id, 'RESERVE', operation.row.programAmountMinor);
      continue;
    }

    const current = stored.get(operation.id);
    if (!current) {
      throw overlayMismatch(snapshot.eventId);
    }
    if (operation.kind === 'release') {
      plan.releases.push(current.id);
      ledgerRow(current.id, 'RELEASE', -current.programAmountMinor);
      continue;
    }

    plan.updates.push(
      treasuryUpdate(current, operation, program.currency, snapshot),
    );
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

export function overlayMismatch(eventId: string): TreasuryMessageError {
  return new TreasuryMessageError(
    'INTERNAL',
    'Snapshot overlay did not match the reserved total.',
    eventId,
  );
}

// Treasury sets the program amount. When it changes, or treasury names the
// source, the stored rate becomes the ratio of the two amounts, dated asOf,
// so source times rate gives the program amount again. A reopen at the same
// amount keeps the rate that was quoted.
function treasuryUpdate(
  current: Reservation,
  operation: Extract<ReservationOp, { kind: 'adjust' | 'reopen' }>,
  programCurrency: string,
  snapshot: { asOf: Date; eventId: string },
): ReservationUpdate {
  const { programAmountMinor, source } = operation;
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
          programCurrency,
          snapshot.eventId,
        ),
        asOf: snapshot.asOf,
      };
  return {
    id: current.id,
    programAmountMinor,
    sourceAmountMinor: nextSource.sourceAmountMinor,
    sourceCurrency: nextSource.sourceCurrency,
    fxNumerator: fx.numerator,
    fxDenominator: fx.denominator,
    fxAsOf: fx.asOf,
    reopen: operation.kind === 'reopen',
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
