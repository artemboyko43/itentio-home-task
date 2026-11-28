import { Injectable } from '@nestjs/common';
import type { TreasuryOutcome } from '../../application/retry';
import { ApplyLimitUpdate } from '../../application/treasury/apply-limit-update';
import { ApplySnapshot } from '../../application/treasury/apply-snapshot';
import { TreasuryInbox } from '../../application/treasury/treasury-inbox';
import type { JsonValue } from '../../domain/records';
import { loadEnv } from '../../config/env';
import { parseEnvelope, parseLimitPayload } from './limit-update';
import { parseSnapshot } from './snapshot';

export const RECONCILIATION_TOPIC = 'treasury.capacity.reconciliations';

export type FailedTreasuryMessage = {
  eventId: string;
  topic: string;
  programId?: string;
  sequence?: bigint;
  payload: { [key: string]: JsonValue };
  error: string;
};

// Turns a parsed treasury message into a use case call. The topic decides
// which one.
@Injectable()
export class TreasuryHandler {
  private readonly reconciliationTopic =
    loadEnv().KAFKA_RECONCILIATION_TOPIC ?? RECONCILIATION_TOPIC;

  constructor(
    private readonly limitUpdates: ApplyLimitUpdate,
    private readonly snapshots: ApplySnapshot,
    private readonly inbox: TreasuryInbox,
  ) {}

  async handle(value: unknown, topic: string): Promise<TreasuryOutcome> {
    const envelope = parseEnvelope(value);
    if (await this.inbox.alreadyHandled(envelope.eventId)) {
      return 'duplicate';
    }
    const payload = payloadObject(envelope.payload);
    if (topic === this.reconciliationTopic) {
      const snapshot = parseSnapshot(envelope.payload, envelope.eventId);
      return this.snapshots.execute({
        eventId: envelope.eventId,
        topic,
        sequence: envelope.sequence,
        programId: envelope.programId,
        asOf: snapshot.asOf,
        currency: snapshot.currency,
        creditLimitMinor: snapshot.creditLimitMinor,
        limitSequence: snapshot.limitSequence,
        status: snapshot.status,
        reservations: snapshot.reservations,
        payload,
      });
    }
    const limit = parseLimitPayload(envelope.payload, envelope.eventId);
    return this.limitUpdates.execute({
      eventId: envelope.eventId,
      topic,
      sequence: envelope.sequence,
      programId: envelope.programId,
      currency: limit.currency,
      creditLimitMinor: limit.creditLimitMinor,
      status: limit.status,
      payload,
    });
  }

  markFailed(input: FailedTreasuryMessage): Promise<void> {
    return this.inbox.recordFailed({
      ...input,
      eventType:
        input.topic === this.reconciliationTopic
          ? 'RECONCILIATION'
          : 'LIMIT_UPDATE',
    });
  }
}

// The payload as an object, or an empty one. It came from JSON.parse, so it
// holds only JSON values.
export function payloadObject(value: unknown): { [key: string]: JsonValue } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value as { [key: string]: JsonValue };
}
