import { z } from 'zod';
import { TreasuryMessageError } from '../../domain/errors';
import { assertCurrency } from '../../domain/money/currency';
import { parseMinor } from '../../domain/money/money';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEQUENCE = (1n << 63n) - 1n;

export const treasuryEnvelopeSchema = z.object({
  eventId: z.string().regex(UUID),
  schemaVersion: z.literal(1),
  sequence: z.string().regex(/^[0-9]+$/),
  occurredAt: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  programId: z.string().regex(UUID),
  payload: z.unknown(),
});

export const limitUpdatePayloadSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  creditLimitMinor: z.string().regex(/^[0-9]+$/),
  status: z.enum(['ACTIVE', 'SUSPENDED']),
});

export type TreasuryEnvelope = {
  eventId: string;
  sequence: bigint;
  occurredAt: string;
  programId: string;
  payload: unknown;
};

export type LimitPayload = {
  currency: string;
  creditLimitMinor: bigint;
  status: 'ACTIVE' | 'SUSPENDED';
};

export function readEventId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('eventId' in value)) {
    return undefined;
  }
  const eventId = value.eventId;
  return typeof eventId === 'string' && UUID.test(eventId)
    ? eventId
    : undefined;
}

export function parseEnvelope(value: unknown): TreasuryEnvelope {
  const eventId = readEventId(value);
  const parsed = treasuryEnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    throw new TreasuryMessageError(
      'VALIDATION_ERROR',
      'Treasury message is invalid.',
      eventId,
    );
  }
  const sequence = BigInt(parsed.data.sequence);
  if (sequence > MAX_SEQUENCE) {
    throw new TreasuryMessageError(
      'VALIDATION_ERROR',
      'sequence is invalid.',
      parsed.data.eventId,
    );
  }
  return {
    eventId: parsed.data.eventId,
    sequence,
    occurredAt: parsed.data.occurredAt,
    programId: parsed.data.programId,
    payload: parsed.data.payload,
  };
}

export function parseLimitPayload(
  payload: unknown,
  eventId: string,
): LimitPayload {
  const parsed = limitUpdatePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new TreasuryMessageError(
      'VALIDATION_ERROR',
      'Limit update payload is invalid.',
      eventId,
    );
  }
  let currency: string;
  try {
    currency = assertCurrency(parsed.data.currency);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown currency';
    throw new TreasuryMessageError('VALIDATION_ERROR', detail, eventId);
  }
  let creditLimitMinor: bigint;
  try {
    creditLimitMinor = parseMinor(parsed.data.creditLimitMinor);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Amount is invalid';
    throw new TreasuryMessageError('VALIDATION_ERROR', detail, eventId);
  }
  return {
    currency,
    creditLimitMinor,
    status: parsed.data.status,
  };
}
