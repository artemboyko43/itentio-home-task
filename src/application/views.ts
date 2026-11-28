import { formatMinor, formatRate } from '../domain/money/money';
import type { LedgerEntry, Reservation } from '../domain/records';

// What a use case answers. These shapes are the API contract, and a saved
// idempotent reply is one of them, so they must not change.

export type ReservationView = {
  id: string;
  programId: string;
  externalInvoiceId: string;
  status: Reservation['status'];
  origin: Reservation['origin'];
  sourceAmountMinor: string;
  sourceCurrency: string;
  programAmountMinor: string;
  programCurrency: string;
  fxRate: string;
  fxAsOf: string;
  reservedAt: string;
  releasedAt: string | null;
  availableMinor: string;
};

export type ReservationPage = {
  data: ReservationView[];
  nextCursor: string | null;
};

export type QuoteView = {
  indicative: true;
  programId: string;
  programCurrency: string;
  sourceAmountMinor: string;
  sourceCurrency: string;
  programAmountMinor: string;
  fxRate: string;
  fxAsOf: string;
  availableMinor: string;
  sufficient: boolean;
};

export type LedgerEntryView = {
  id: string;
  programId: string;
  reservationId: string | null;
  type: LedgerEntry['type'];
  reservedDeltaMinor: string;
  reservedAfterMinor: string;
  limitAfterMinor: string;
  actorSubject: string;
  correlationId: string;
  metadata: unknown;
  createdAt: string;
};

export type LedgerPage = {
  data: LedgerEntryView[];
  nextCursor: string | null;
};

export function presentReservation(
  reservation: Reservation,
  programCurrency: string,
  availableMinor: bigint,
): ReservationView {
  return {
    id: reservation.id,
    programId: reservation.programId,
    externalInvoiceId: reservation.externalInvoiceId,
    status: reservation.status,
    origin: reservation.origin,
    sourceAmountMinor: formatMinor(reservation.sourceAmountMinor),
    sourceCurrency: reservation.sourceCurrency,
    programAmountMinor: formatMinor(reservation.programAmountMinor),
    programCurrency,
    fxRate: formatRate(reservation.fxNumerator, reservation.fxDenominator),
    fxAsOf: reservation.fxAsOf.toISOString(),
    reservedAt: reservation.reservedAt.toISOString(),
    releasedAt: reservation.releasedAt
      ? reservation.releasedAt.toISOString()
      : null,
    availableMinor: formatMinor(availableMinor),
  };
}

export function presentLedgerEntry(
  entry: LedgerEntry,
  createdAt: string,
): LedgerEntryView {
  return {
    id: entry.id,
    programId: entry.programId,
    reservationId: entry.reservationId,
    type: entry.type,
    reservedDeltaMinor: formatMinor(entry.reservedDeltaMinor),
    reservedAfterMinor: formatMinor(entry.reservedAfterMinor),
    limitAfterMinor: formatMinor(entry.limitAfterMinor),
    actorSubject: entry.actorSubject,
    correlationId: entry.correlationId,
    metadata: entry.metadata,
    createdAt,
  };
}
