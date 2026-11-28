import { randomUUID } from 'node:crypto';
import { unknownProgram } from '../../domain/errors';
import {
  assertSameCurrency,
  planLimitUpdate,
} from '../../domain/program/limit';
import type { JsonValue, ProgramStatus } from '../../domain/records';
import { ConcurrencyConflict } from '../errors';
import type { AccountStore, AccountTx } from '../ports/account-store';
import type { Clock } from '../ports/clock';
import { withTreasuryRetry, type TreasuryOutcome } from '../retry';

export type LimitUpdateInput = {
  eventId: string;
  topic: string;
  sequence: bigint;
  programId: string;
  currency: string;
  creditLimitMinor: bigint;
  status: ProgramStatus;
  payload: { [key: string]: JsonValue };
};

// Treasury sets a program's limit and status. The inbox row is written in the
// same transaction, so a second delivery changes nothing.
export class ApplyLimitUpdate {
  constructor(
    private readonly store: AccountStore,
    private readonly clock: Clock,
  ) {}

  execute(input: LimitUpdateInput): Promise<TreasuryOutcome> {
    return withTreasuryRetry(() =>
      this.store.inTransaction((tx) => this.write(tx, input)),
    );
  }

  private async write(
    tx: AccountTx,
    input: LimitUpdateInput,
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

    const processedAt = this.clock();
    const record = {
      eventId: input.eventId,
      topic: input.topic,
      eventType: 'LIMIT_UPDATE' as const,
      sequence: input.sequence,
      programId: input.programId,
      payload: input.payload,
      processedAt,
    };
    const plan = planLimitUpdate(locked, input, randomUUID);
    if (plan.stale) {
      await tx.saveInbox({ ...record, status: 'IGNORED_STALE' }, inbox);
      return 'stale';
    }

    if (
      !(await tx.updateProgram(locked.id, locked.version, {
        creditLimitMinor: input.creditLimitMinor,
        status: input.status,
        limitSequence: input.sequence,
      }))
    ) {
      throw new ConcurrencyConflict();
    }
    if (plan.ledger) {
      await tx.appendLedger([plan.ledger]);
    }
    await tx.saveInbox({ ...record, status: 'APPLIED' }, inbox);
    return 'applied';
  }
}
