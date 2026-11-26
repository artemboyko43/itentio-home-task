import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CapacityAccountService,
  type LimitUpdateOutcome,
} from '../capacity/capacity-account.service';
import { PrismaService } from '../prisma/prisma.service';
import { parseEnvelope, parseLimitPayload } from './limit-update';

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
  constructor(
    private readonly accounts: CapacityAccountService,
    private readonly prisma: PrismaService,
  ) {}

  async handle(value: unknown, topic: string): Promise<LimitUpdateOutcome> {
    const envelope = parseEnvelope(value);
    const existing = await this.prisma.inboxMessage.findUnique({
      where: { eventId: envelope.eventId },
    });
    if (existing) {
      return 'duplicate';
    }
    const payload = parseLimitPayload(envelope.payload, envelope.eventId);
    const stored = limitPayload(envelope.payload);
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
          eventType: 'LIMIT_UPDATE',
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
