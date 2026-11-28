import { randomUUID } from 'node:crypto';
import { unknownProgram } from '../../domain/errors';
import { assertSameCurrency } from '../../domain/program/limit';
import type { SnapshotReservation } from '../../domain/reconciliation/reconcile';
import {
  isStaleSnapshot,
  overlayMismatch,
  planSnapshot,
} from '../../domain/reconciliation/snapshot-plan';
import type { JsonValue, ProgramStatus } from '../../domain/records';
import { ConcurrencyConflict } from '../errors';
import type { AccountStore, AccountTx } from '../ports/account-store';
import type { Clock } from '../ports/clock';
import { withTreasuryRetry, type TreasuryOutcome } from '../retry';

export type SnapshotInput = {
  eventId: string;
  topic: string;
  sequence: bigint;
  programId: string;
  asOf: Date;
  currency: string;
  creditLimitMinor: bigint;
  limitSequence: bigint;
  status: ProgramStatus;
  reservations: SnapshotReservation[];
  payload: { [key: string]: JsonValue };
};

// Treasury's list of what was outstanding at asOf. Everything up to asOf is
// treasury's; what we did strictly after it stays as we left it.
export class ApplySnapshot {
  constructor(
    private readonly store: AccountStore,
    private readonly clock: Clock,
  ) {}

  execute(input: SnapshotInput): Promise<TreasuryOutcome> {
    return withTreasuryRetry(() =>
      this.store.inTransaction((tx) => this.write(tx, input)),
    );
  }

  private async write(
    tx: AccountTx,
    input: SnapshotInput,
  ): Promise<TreasuryOutcome> {
    const inbox = await tx.lockInbox(input.eventId);
    if (inbox === 'duplicate') {
      return 'duplicate';
    }
    const locked = await tx.lockProgram(input.programId);
    if (!locked) {
      throw unknownProgram(input.programId, input.eventId);
    }
    assertSameCurrency(locked, input.currency, input.eventId);
    const record = {
      eventId: input.eventId,
      topic: input.topic,
      eventType: 'RECONCILIATION' as const,
      sequence: input.sequence,
      programId: input.programId,
      payload: input.payload,
    };
    if (isStaleSnapshot(locked, input)) {
      await tx.saveInbox(
        { ...record, status: 'IGNORED_STALE', processedAt: this.clock() },
        inbox,
      );
      return 'stale';
    }

    const stored = await tx.loadSnapshotScope(
      locked.id,
      input.asOf,
      input.reservations.map((row) => row.externalInvoiceId),
    );
    const plan = planSnapshot({
      program: locked,
      stored,
      snapshot: input,
      newId: randomUUID,
    });
    if (!(await tx.writeSnapshotPlan(plan, input.asOf))) {
      throw overlayMismatch(input.eventId);
    }
    if ((await tx.sumActive(locked.id)) !== plan.reservedAfter) {
      throw overlayMismatch(input.eventId);
    }

    if (
      !(await tx.updateProgram(locked.id, locked.version, {
        creditLimitMinor: plan.program.creditLimitMinor,
        status: plan.program.status,
        limitSequence: plan.program.limitSequence,
        reservedMinor: plan.reservedAfter,
        snapshotSequence: input.sequence,
        snapshotAsOf: input.asOf,
      }))
    ) {
      throw new ConcurrencyConflict();
    }
    await tx.saveInbox(
      { ...record, status: 'APPLIED', processedAt: this.clock() },
      inbox,
    );
    return 'applied';
  }
}
