import type { Prisma } from '@prisma/client';
import type { SnapshotReservation } from '../treasury/reconcile';
import type { ReservationView } from './reservation-view';

export type OpenProgram = {
  name: string;
  currency: string;
  creditLimitMinor: bigint;
  actorSubject: string;
  correlationId: string;
};

export type ReserveInvoice = {
  programId: string;
  externalInvoiceId: string;
  sourceAmountMinor: bigint;
  sourceCurrency: string;
  actorSubject: string;
  correlationId: string;
  idempotencyKey: string;
  method: string;
  path: string;
  requestHash: string;
};

export type StoredResponse = {
  status: number;
  body: ReservationView;
  replayed?: boolean;
};

export type ReleaseReservation = {
  reservationId: string;
  actorSubject: string;
  correlationId: string;
  idempotencyKey: string;
  method: string;
  path: string;
  requestHash: string;
};

export type IdempotentCall = {
  actorSubject: string;
  method: string;
  path: string;
  idempotencyKey: string;
  requestHash: string;
};

export type LockedProgram = {
  id: string;
  currency: string;
  creditLimitMinor: bigint | number | string;
  reservedMinor: bigint | number | string;
  status: 'ACTIVE' | 'SUSPENDED';
  limitSequence: bigint | number | string;
  snapshotSequence: bigint | number | string;
  snapshotAsOf: Date | null;
  version: number | string;
};

export type ApplyLimitUpdate = {
  eventId: string;
  topic: string;
  sequence: bigint;
  programId: string;
  currency: string;
  creditLimitMinor: bigint;
  status: 'ACTIVE' | 'SUSPENDED';
  payload: Prisma.InputJsonValue;
};

export type LimitUpdateOutcome = 'applied' | 'stale' | 'duplicate';

export type ApplySnapshot = {
  eventId: string;
  topic: string;
  sequence: bigint;
  programId: string;
  asOf: Date;
  currency: string;
  creditLimitMinor: bigint;
  limitSequence: bigint;
  status: 'ACTIVE' | 'SUSPENDED';
  reservations: SnapshotReservation[];
  payload: Prisma.InputJsonValue;
};
