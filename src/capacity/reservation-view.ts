import type { Reservation } from '@prisma/client';
import { formatMinor, formatRate } from '../common/money/money';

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
