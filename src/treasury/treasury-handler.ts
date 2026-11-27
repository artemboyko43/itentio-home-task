import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CapacityAccountService,
  type LimitUpdateOutcome,
} from '../capacity/capacity-account.service';
import { loadEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { parseEnvelope, parseLimitPayload } from './limit-update';
import { parseSnapshot } from './snapshot';

export const RECONCILIATION_TOPIC = 'treasury.capacity.reconciliations';

export type FailedLimitUpdate = {
  eventId: string;
  topic: string;
  programId?: string;
  sequence?: bigint;
  payload: Prisma.InputJsonValue;
  error: string;
};

@Injectable()
export class TreasuryHandler {
  private readonly reconciliationTopic =
    loadEnv().KAFKA_RECONCILIATION_TOPIC ?? RECONCILIATION_TOPIC;

  constructor(
    private readonly accounts: CapacityAccountService,
    private readonly prisma: PrismaService,
  ) {}

  async handle(value: unknown, topic: string): Promise<LimitUpdateOutcome> {
    const envelope = parseEnvelope(value);
    const existing = await this.prisma.inboxMessage.findUnique({
      where: { eventId: envelope.eventId },
    });
    if (existing && existing.status !== 'FAILED') {
      return 'duplicate';
    }
    const stored = limitPayload(envelope.payload);
    if (topic === this.reconciliationTopic) {
      const snapshot = parseSnapshot(envelope.payload, envelope.eventId);
      return this.accounts.applySnapshot({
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
        payload: stored,
      });
    }
    const payload = parseLimitPayload(envelope.payload, envelope.eventId);
    return this.accounts.applyLimitUpdate({
      eventId: envelope.eventId,
      topic,
      sequence: envelope.sequence,
      programId: envelope.programId,
      currency: payload.currency,
      creditLimitMinor: payload.creditLimitMinor,
      status: payload.status,
      payload: stored,
    });
  }

  async markFailed(input: FailedLimitUpdate): Promise<void> {
    try {
      await this.prisma.inboxMessage.create({
        data: {
          eventId: input.eventId,
          topic: input.topic,
          eventType:
            input.topic === this.reconciliationTopic
              ? 'RECONCILIATION'
              : 'LIMIT_UPDATE',
          sequence: input.sequence,
          programId: input.programId,
          status: 'FAILED',
          error: input.error.slice(0, 500),
          payload: input.payload,
          processedAt: new Date(),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return;
      }
      throw error;
    }
  }
}

function limitPayload(payload: unknown): Prisma.InputJsonValue {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  return payload;
}
