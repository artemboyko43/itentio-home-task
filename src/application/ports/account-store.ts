import type { ProgramBalance } from '../../domain/program/program';
import type { SnapshotPlan } from '../../domain/reconciliation/snapshot-plan';
import type {
  InboxStatus,
  JsonValue,
  LedgerEntry,
  NewLedgerEntry,
  NewReservation,
  Program,
  ProgramStatus,
  Reservation,
} from '../../domain/records';
import type { ReservationView } from '../views';

export const ACCOUNT_STORE = Symbol('ACCOUNT_STORE');

// A program row the transaction has locked. Nobody else can change it until
// the transaction ends.
export type LockedProgram = ProgramBalance & {
  limitSequence: bigint;
  snapshotSequence: bigint;
  snapshotAsOf: Date | null;
};

// Who asked, and for what, in the caller's own words.
export type IdempotencyKey = {
  actorSubject: string;
  method: string;
  path: string;
  key: string;
};

export type ReplyOutcome = 'created' | 'ok';

export type SavedReply = {
  requestHash: string;
  outcome: ReplyOutcome;
  body: ReservationView;
};

export type InboxClaim = 'new' | 'failed' | 'duplicate';

export type InboxRecord = {
  eventId: string;
  topic: string;
  eventType: 'LIMIT_UPDATE' | 'RECONCILIATION';
  sequence?: bigint;
  programId?: string;
  status: InboxStatus;
  error?: string;
  payload: { [key: string]: JsonValue };
  processedAt: Date;
};

export type ProgramChanges = Partial<{
  creditLimitMinor: bigint;
  reservedMinor: bigint;
  status: ProgramStatus;
  limitSequence: bigint;
  snapshotSequence: bigint;
  snapshotAsOf: Date;
}>;

export type ReservationCursor = { createdAt: string; id: string };
export type ProgramCursor = { createdAt: string; id: string };

// Every write that changes a balance happens inside one of these.
export interface AccountTx {
  lockProgram(programId: string): Promise<LockedProgram | null>;
  findProgram(programId: string): Promise<Program | null>;
  createProgram(program: {
    id: string;
    name: string;
    currency: string;
    creditLimitMinor: bigint;
  }): Promise<Program>;
  // False when the version moved, so the caller can retry.
  updateProgram(
    programId: string,
    version: number,
    changes: ProgramChanges,
  ): Promise<boolean>;

  findSavedReply(key: IdempotencyKey): Promise<SavedReply | null>;
  saveReply(key: IdempotencyKey, reply: SavedReply): Promise<void>;

  findReservation(reservationId: string): Promise<Reservation | null>;
  findReservationByInvoice(
    programId: string,
    externalInvoiceId: string,
  ): Promise<Reservation | null>;
  insertReservation(reservation: NewReservation): Promise<Reservation>;
  markReleased(reservationId: string, releasedAt: Date): Promise<Reservation>;

  // Rows are written in the order given, so `seq` follows that order.
  appendLedger(entries: readonly NewLedgerEntry[]): Promise<void>;

  lockInbox(eventId: string): Promise<InboxClaim>;
  saveInbox(record: InboxRecord, claim: InboxClaim): Promise<void>;

  // The active rows, the rows released after asOf, and the named invoices.
  loadSnapshotScope(
    programId: string,
    asOf: Date,
    externalInvoiceIds: readonly string[],
  ): Promise<Reservation[]>;
  // False when a row was not where the plan expected it.
  writeSnapshotPlan(plan: SnapshotPlan, asOf: Date): Promise<boolean>;
  sumActive(programId: string): Promise<bigint>;
}

export interface AccountStore {
  inTransaction<T>(work: (tx: AccountTx) => Promise<T>): Promise<T>;

  findProgram(programId: string): Promise<Program | null>;
  findReservation(reservationId: string): Promise<Reservation | null>;
  findReservationWithProgram(
    reservationId: string,
  ): Promise<{ reservation: Reservation; program: Program } | null>;
  findSavedReply(key: IdempotencyKey): Promise<SavedReply | null>;

  // Newest first. `cursorCreatedAt` is the row's time at full precision.
  pagePrograms(query: {
    after?: ProgramCursor;
    take: number;
  }): Promise<{ program: Program; cursorCreatedAt: string }[]>;
  // Newest first. `cursorCreatedAt` is the row's time at full precision.
  pageReservations(query: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    after?: ReservationCursor;
    take: number;
  }): Promise<{ reservation: Reservation; cursorCreatedAt: string }[]>;
  // Newest first by seq.
  pageLedger(query: {
    programId: string;
    beforeSeq?: string;
    take: number;
  }): Promise<{ entry: LedgerEntry; seq: string; createdAt: string }[]>;

  findInbox(eventId: string): Promise<{ status: InboxStatus } | null>;
  recordFailedMessage(record: InboxRecord): Promise<void>;

  ping(): Promise<void>;
}
