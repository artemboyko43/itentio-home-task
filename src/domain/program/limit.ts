import { TreasuryMessageError } from '../errors';
import { formatMinor } from '../money/money';
import type { NewLedgerEntry, ProgramStatus } from '../records';

export type LimitUpdate = {
  eventId: string;
  sequence: bigint;
  creditLimitMinor: bigint;
  status: ProgramStatus;
};

// A program keeps the currency it was opened with. A treasury message in
// another currency can never be applied.
export function assertSameCurrency(
  program: { id: string; currency: string },
  currency: string,
  eventId: string,
): void {
  if (program.currency !== currency) {
    throw new TreasuryMessageError(
      'CURRENCY_MISMATCH',
      `Program ${program.id} currency is ${program.currency}.`,
      eventId,
    );
  }
}

// A limit update applies only when its sequence is newer than the stored one.
// It writes a LIMIT_SET row only when the limit or the status really changes.
export function planLimitUpdate(
  program: {
    id: string;
    creditLimitMinor: bigint;
    reservedMinor: bigint;
    status: ProgramStatus;
    limitSequence: bigint;
  },
  update: LimitUpdate,
  newId: () => string,
): { stale: true } | { stale: false; ledger: NewLedgerEntry | null } {
  if (update.sequence <= program.limitSequence) {
    return { stale: true };
  }
  const changed =
    program.creditLimitMinor !== update.creditLimitMinor ||
    program.status !== update.status;
  if (!changed) {
    return { stale: false, ledger: null };
  }
  return {
    stale: false,
    ledger: {
      id: newId(),
      programId: program.id,
      type: 'LIMIT_SET',
      reservedDeltaMinor: 0n,
      reservedAfterMinor: program.reservedMinor,
      limitAfterMinor: update.creditLimitMinor,
      actorSubject: 'treasury',
      correlationId: update.eventId,
      metadata: {
        previousCreditLimitMinor: formatMinor(program.creditLimitMinor),
        creditLimitMinor: formatMinor(update.creditLimitMinor),
        previousStatus: program.status,
        status: update.status,
      },
    },
  };
}
