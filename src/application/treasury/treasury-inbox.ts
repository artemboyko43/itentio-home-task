import type { JsonValue } from '../../domain/records';
import type { AccountStore } from '../ports/account-store';
import type { Clock } from '../ports/clock';
import { isDuplicate } from '../retry';

export type FailedMessage = {
  eventId: string;
  topic: string;
  eventType: 'LIMIT_UPDATE' | 'RECONCILIATION';
  programId?: string;
  sequence?: bigint;
  payload: { [key: string]: JsonValue };
  error: string;
};

// What the inbox already knows about an event.
export class TreasuryInbox {
  constructor(
    private readonly store: AccountStore,
    private readonly clock: Clock,
  ) {}

  // An event that was applied or ignored needs no more work. A failed event
  // may be applied again, which is how a dead-letter replay works.
  async alreadyHandled(eventId: string): Promise<boolean> {
    const existing = await this.store.findInbox(eventId);
    return existing !== null && existing.status !== 'FAILED';
  }

  // Records the failure once. A second copy of the same event leaves the
  // first row as it is.
  async recordFailed(message: FailedMessage): Promise<void> {
    try {
      await this.store.recordFailedMessage({
        eventId: message.eventId,
        topic: message.topic,
        eventType: message.eventType,
        sequence: message.sequence,
        programId: message.programId,
        status: 'FAILED',
        error: message.error.slice(0, 500),
        payload: message.payload,
        processedAt: this.clock(),
      });
    } catch (error) {
      if (isDuplicate(error, 'inbox')) {
        return;
      }
      throw error;
    }
  }
}
