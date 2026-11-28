// The facts the service keeps. Plain data, so any store can hold them.

export type ProgramStatus = 'ACTIVE' | 'SUSPENDED';
export type ReservationStatus = 'ACTIVE' | 'RELEASED';
export type ReservationOrigin = 'API' | 'TREASURY';
export type LedgerEntryType = 'RESERVE' | 'RELEASE' | 'ADJUST' | 'LIMIT_SET';
export type InboxStatus = 'APPLIED' | 'IGNORED_STALE' | 'FAILED';

export type Program = {
  id: string;
  name: string;
  currency: string;
  creditLimitMinor: bigint;
  reservedMinor: bigint;
  status: ProgramStatus;
  limitSequence: bigint;
  snapshotSequence: bigint;
  snapshotAsOf: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type Reservation = {
  id: string;
  programId: string;
  externalInvoiceId: string;
  status: ReservationStatus;
  origin: ReservationOrigin;
  sourceAmountMinor: bigint;
  sourceCurrency: string;
  programAmountMinor: bigint;
  fxNumerator: bigint;
  fxDenominator: bigint;
  fxAsOf: Date;
  reservedAt: Date;
  releasedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewReservation = Omit<
  Reservation,
  'releasedAt' | 'createdAt' | 'updatedAt'
>;

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type LedgerEntry = {
  id: string;
  programId: string;
  reservationId: string | null;
  type: LedgerEntryType;
  reservedDeltaMinor: bigint;
  reservedAfterMinor: bigint;
  limitAfterMinor: bigint;
  actorSubject: string;
  correlationId: string;
  metadata: unknown;
  seq: bigint;
  createdAt: Date;
};

export type NewLedgerEntry = {
  id: string;
  programId: string;
  reservationId?: string | null;
  type: LedgerEntryType;
  reservedDeltaMinor: bigint;
  reservedAfterMinor: bigint;
  limitAfterMinor: bigint;
  actorSubject: string;
  correlationId: string;
  metadata: { [key: string]: JsonValue };
};
