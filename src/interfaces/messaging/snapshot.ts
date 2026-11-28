import { z } from 'zod';
import { TreasuryMessageError } from '../../domain/errors';
import { assertCurrency } from '../../domain/money/currency';
import { parseMinor } from '../../domain/money/money';
import type { SnapshotReservation } from '../../domain/reconciliation/reconcile';

const MAX_RESERVATIONS = 5000;
const MAX_SEQUENCE = (1n << 63n) - 1n;

const reservationSchema = z
  .object({
    externalInvoiceId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    programAmountMinor: z.string().regex(/^[0-9]+$/),
    sourceAmountMinor: z
      .string()
      .regex(/^[0-9]+$/)
      .optional(),
    sourceCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  })
  .superRefine((value, context) => {
    const hasAmount = value.sourceAmountMinor !== undefined;
    const hasCurrency = value.sourceCurrency !== undefined;
    if (hasAmount !== hasCurrency) {
      context.addIssue({
        code: 'custom',
        message: 'source amount and currency are required together',
      });
    }
  });

export const snapshotPayloadSchema = z.object({
  asOf: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  currency: z.string().regex(/^[A-Z]{3}$/),
  creditLimitMinor: z.string().regex(/^[0-9]+$/),
  limitSequence: z.string().regex(/^[0-9]+$/),
  status: z.enum(['ACTIVE', 'SUSPENDED']),
  reservations: z.array(reservationSchema).max(MAX_RESERVATIONS),
});

export type SnapshotPayload = {
  asOf: Date;
  currency: string;
  creditLimitMinor: bigint;
  limitSequence: bigint;
  status: 'ACTIVE' | 'SUSPENDED';
  reservations: SnapshotReservation[];
};

export function parseSnapshot(
  payload: unknown,
  eventId: string,
): SnapshotPayload {
  const parsed = snapshotPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new TreasuryMessageError(
      'VALIDATION_ERROR',
      'Reconciliation payload is invalid.',
      eventId,
    );
  }
  const seen = new Set<string>();
  for (const row of parsed.data.reservations) {
    if (seen.has(row.externalInvoiceId)) {
      throw new TreasuryMessageError(
        'VALIDATION_ERROR',
        `Snapshot reservations repeat ${row.externalInvoiceId}.`,
        eventId,
      );
    }
    seen.add(row.externalInvoiceId);
  }
  let currency: string;
  try {
    currency = assertCurrency(parsed.data.currency);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown currency';
    throw new TreasuryMessageError('VALIDATION_ERROR', detail, eventId);
  }
  return {
    asOf: new Date(parsed.data.asOf),
    currency,
    creditLimitMinor: positiveMinor(
      parsed.data.creditLimitMinor,
      eventId,
      true,
    ),
    limitSequence: sequence(parsed.data.limitSequence, eventId),
    status: parsed.data.status,
    reservations: parsed.data.reservations.map((row) => {
      const programAmountMinor = positiveMinor(
        row.programAmountMinor,
        eventId,
        false,
      );
      if (!row.sourceAmountMinor || !row.sourceCurrency) {
        return { externalInvoiceId: row.externalInvoiceId, programAmountMinor };
      }
      let sourceCurrency: string;
      try {
        sourceCurrency = assertCurrency(row.sourceCurrency);
      } catch (error) {
        const detail =
          error instanceof Error ? error.message : 'Unknown currency';
        throw new TreasuryMessageError('VALIDATION_ERROR', detail, eventId);
      }
      return {
        externalInvoiceId: row.externalInvoiceId,
        programAmountMinor,
        source: {
          sourceAmountMinor: positiveMinor(
            row.sourceAmountMinor,
            eventId,
            false,
          ),
          sourceCurrency,
        },
      };
    }),
  };
}

function positiveMinor(
  value: string,
  eventId: string,
  allowZero: boolean,
): bigint {
  let amount: bigint;
  try {
    amount = parseMinor(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Amount is invalid';
    throw new TreasuryMessageError('VALIDATION_ERROR', detail, eventId);
  }
  if (!allowZero && amount <= 0n) {
    throw new TreasuryMessageError(
      'VALIDATION_ERROR',
      'Amount must be a positive minor-unit string.',
      eventId,
    );
  }
  return amount;
}

function sequence(value: string, eventId: string): bigint {
  const parsed = BigInt(value);
  if (parsed > MAX_SEQUENCE) {
    throw new TreasuryMessageError(
      'VALIDATION_ERROR',
      'limitSequence is invalid.',
      eventId,
    );
  }
  return parsed;
}
