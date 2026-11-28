import type { SnapshotPlan } from '../../domain/reconciliation/snapshot-plan';
import type {
  InboxStatus,
  LedgerEntry,
  NewLedgerEntry,
  NewReservation,
  Program,
  Reservation,
} from '../../domain/records';
import { DuplicateKey } from '../errors';
import type {
  AccountStore,
  AccountTx,
  IdempotencyKey,
  InboxClaim,
  InboxRecord,
  LockedProgram,
  ProgramChanges,
  ProgramCursor,
  ReservationCursor,
  SavedReply,
} from '../ports/account-store';

type State = {
  programs: Map<string, Program>;
  reservations: Map<string, Reservation>;
  ledger: LedgerEntry[];
  replies: Map<string, SavedReply>;
  inbox: Map<string, InboxRecord>;
  seq: bigint;
};

// A store for unit tests of the use cases. A transaction works on a copy of
// the state and keeps it only when the work succeeds, like a real rollback.
export class InMemoryAccountStore implements AccountStore {
  state: State = {
    programs: new Map(),
    reservations: new Map(),
    ledger: [],
    replies: new Map(),
    inbox: new Map(),
    seq: 0n,
  };
  // The next n program updates report a moved version.
  versionConflicts = 0;
  transactions = 0;

  addProgram(program: Partial<Program> & { id: string }): Program {
    const now = new Date('2026-11-26T00:00:00.000Z');
    const row: Program = {
      name: 'Test program',
      currency: 'USD',
      creditLimitMinor: 0n,
      reservedMinor: 0n,
      status: 'ACTIVE',
      limitSequence: 0n,
      snapshotSequence: 0n,
      snapshotAsOf: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
      ...program,
    };
    this.state.programs.set(row.id, row);
    return row;
  }

  async inTransaction<T>(work: (tx: AccountTx) => Promise<T>): Promise<T> {
    this.transactions += 1;
    const draft = structuredClone(this.state);
    const result = await work(new InMemoryTx(draft, this));
    this.state = draft;
    return result;
  }

  findProgram(programId: string): Promise<Program | null> {
    return Promise.resolve(this.state.programs.get(programId) ?? null);
  }

  findReservation(reservationId: string): Promise<Reservation | null> {
    return Promise.resolve(this.state.reservations.get(reservationId) ?? null);
  }

  findReservationWithProgram(
    reservationId: string,
  ): Promise<{ reservation: Reservation; program: Program } | null> {
    const reservation = this.state.reservations.get(reservationId);
    const program = reservation
      ? this.state.programs.get(reservation.programId)
      : undefined;
    return Promise.resolve(
      reservation && program ? { reservation, program } : null,
    );
  }

  findSavedReply(key: IdempotencyKey): Promise<SavedReply | null> {
    return Promise.resolve(this.state.replies.get(replyKey(key)) ?? null);
  }

  pagePrograms(query: {
    after?: ProgramCursor;
    take: number;
  }): Promise<{ program: Program; cursorCreatedAt: string }[]> {
    const after = query.after;
    const rows = [...this.state.programs.values()]
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .filter(
        (row) =>
          !after ||
          row.createdAt.toISOString() < after.createdAt ||
          (row.createdAt.toISOString() === after.createdAt &&
            row.id < after.id),
      )
      .slice(0, query.take);
    return Promise.resolve(
      rows.map((program) => ({
        program,
        cursorCreatedAt: program.createdAt.toISOString(),
      })),
    );
  }

  pageReservations(query: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    after?: ReservationCursor;
    take: number;
  }): Promise<{ reservation: Reservation; cursorCreatedAt: string }[]> {
    const rows = [...this.state.reservations.values()]
      .filter((row) => row.programId === query.programId)
      .filter((row) => !query.status || row.status === query.status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, query.take);
    return Promise.resolve(
      rows.map((reservation) => ({
        reservation,
        cursorCreatedAt: reservation.createdAt.toISOString(),
      })),
    );
  }

  pageLedger(query: {
    programId: string;
    beforeSeq?: string;
    take: number;
  }): Promise<{ entry: LedgerEntry; seq: string; createdAt: string }[]> {
    const rows = this.ledgerOf(query.programId)
      .reverse()
      .filter(
        (row) =>
          query.beforeSeq === undefined || row.seq < BigInt(query.beforeSeq),
      )
      .slice(0, query.take);
    return Promise.resolve(
      rows.map((entry) => ({
        entry,
        seq: entry.seq.toString(),
        createdAt: entry.createdAt.toISOString(),
      })),
    );
  }

  findInbox(eventId: string): Promise<{ status: InboxStatus } | null> {
    const row = this.state.inbox.get(eventId);
    return Promise.resolve(row ? { status: row.status } : null);
  }

  recordFailedMessage(record: InboxRecord): Promise<void> {
    if (this.state.inbox.has(record.eventId)) {
      return Promise.reject(new DuplicateKey('inbox'));
    }
    this.state.inbox.set(record.eventId, record);
    return Promise.resolve();
  }

  ping(): Promise<void> {
    return Promise.resolve();
  }

  ledgerOf(programId: string): LedgerEntry[] {
    return this.state.ledger.filter((row) => row.programId === programId);
  }

  reservationsOf(programId: string): Reservation[] {
    return [...this.state.reservations.values()].filter(
      (row) => row.programId === programId,
    );
  }
}

class InMemoryTx implements AccountTx {
  constructor(
    private readonly state: State,
    private readonly owner: InMemoryAccountStore,
  ) {}

  lockProgram(programId: string): Promise<LockedProgram | null> {
    const program = this.state.programs.get(programId);
    return Promise.resolve(program ? { ...program } : null);
  }

  findProgram(programId: string): Promise<Program | null> {
    return Promise.resolve(this.state.programs.get(programId) ?? null);
  }

  createProgram(program: {
    id: string;
    name: string;
    currency: string;
    creditLimitMinor: bigint;
  }): Promise<Program> {
    if (this.state.programs.has(program.id)) {
      return Promise.reject(new DuplicateKey('program'));
    }
    const now = new Date();
    const row: Program = {
      ...program,
      reservedMinor: 0n,
      status: 'ACTIVE',
      limitSequence: 0n,
      snapshotSequence: 0n,
      snapshotAsOf: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.state.programs.set(row.id, row);
    return Promise.resolve(row);
  }

  updateProgram(
    programId: string,
    version: number,
    changes: ProgramChanges,
  ): Promise<boolean> {
    const program = this.state.programs.get(programId);
    if (this.owner.versionConflicts > 0) {
      this.owner.versionConflicts -= 1;
      return Promise.resolve(false);
    }
    if (!program || program.version !== version) {
      return Promise.resolve(false);
    }
    this.state.programs.set(programId, {
      ...program,
      ...changes,
      version: program.version + 1,
      updatedAt: new Date(),
    });
    return Promise.resolve(true);
  }

  findSavedReply(key: IdempotencyKey): Promise<SavedReply | null> {
    return Promise.resolve(this.state.replies.get(replyKey(key)) ?? null);
  }

  saveReply(key: IdempotencyKey, reply: SavedReply): Promise<void> {
    if (this.state.replies.has(replyKey(key))) {
      return Promise.reject(new DuplicateKey('idempotency'));
    }
    this.state.replies.set(replyKey(key), reply);
    return Promise.resolve();
  }

  findReservation(reservationId: string): Promise<Reservation | null> {
    return Promise.resolve(this.state.reservations.get(reservationId) ?? null);
  }

  findReservationByInvoice(
    programId: string,
    externalInvoiceId: string,
  ): Promise<Reservation | null> {
    const row = [...this.state.reservations.values()].find(
      (item) =>
        item.programId === programId &&
        item.externalInvoiceId === externalInvoiceId,
    );
    return Promise.resolve(row ?? null);
  }

  insertReservation(reservation: NewReservation): Promise<Reservation> {
    const now = new Date();
    const row: Reservation = {
      ...reservation,
      releasedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.reservations.set(row.id, row);
    return Promise.resolve(row);
  }

  markReleased(reservationId: string, releasedAt: Date): Promise<Reservation> {
    const row = this.state.reservations.get(reservationId);
    if (!row) {
      return Promise.reject(new Error(`no reservation ${reservationId}`));
    }
    const released: Reservation = { ...row, status: 'RELEASED', releasedAt };
    this.state.reservations.set(reservationId, released);
    return Promise.resolve(released);
  }

  appendLedger(entries: readonly NewLedgerEntry[]): Promise<void> {
    for (const entry of entries) {
      this.state.seq += 1n;
      this.state.ledger.push({
        ...entry,
        reservationId: entry.reservationId ?? null,
        seq: this.state.seq,
        createdAt: new Date(),
      });
    }
    return Promise.resolve();
  }

  lockInbox(eventId: string): Promise<InboxClaim> {
    const row = this.state.inbox.get(eventId);
    if (!row) {
      return Promise.resolve('new');
    }
    return Promise.resolve(row.status === 'FAILED' ? 'failed' : 'duplicate');
  }

  saveInbox(record: InboxRecord, claim: InboxClaim): Promise<void> {
    if (claim === 'new' && this.state.inbox.has(record.eventId)) {
      return Promise.reject(new DuplicateKey('inbox'));
    }
    this.state.inbox.set(record.eventId, record);
    return Promise.resolve();
  }

  loadSnapshotScope(
    programId: string,
    asOf: Date,
    externalInvoiceIds: readonly string[],
  ): Promise<Reservation[]> {
    return Promise.resolve(
      [...this.state.reservations.values()].filter(
        (row) =>
          row.programId === programId &&
          (row.status === 'ACTIVE' ||
            (row.releasedAt !== null && row.releasedAt > asOf) ||
            externalInvoiceIds.includes(row.externalInvoiceId)),
      ),
    );
  }

  async writeSnapshotPlan(plan: SnapshotPlan, asOf: Date): Promise<boolean> {
    for (const row of plan.inserts) {
      await this.insertReservation(row);
    }
    for (const id of plan.releases) {
      const row = this.state.reservations.get(id);
      if (!row || row.status !== 'ACTIVE') {
        return false;
      }
      this.state.reservations.set(id, {
        ...row,
        status: 'RELEASED',
        releasedAt: asOf,
      });
    }
    for (const update of plan.updates) {
      const row = this.state.reservations.get(update.id);
      if (!row) {
        return false;
      }
      this.state.reservations.set(update.id, {
        ...row,
        programAmountMinor: update.programAmountMinor,
        sourceAmountMinor: update.sourceAmountMinor,
        sourceCurrency: update.sourceCurrency,
        fxNumerator: update.fxNumerator,
        fxDenominator: update.fxDenominator,
        fxAsOf: update.fxAsOf,
        ...(update.reopen
          ? { status: 'ACTIVE', reservedAt: asOf, releasedAt: null }
          : {}),
      });
    }
    await this.appendLedger(plan.ledger);
    return true;
  }

  sumActive(programId: string): Promise<bigint> {
    return Promise.resolve(
      [...this.state.reservations.values()]
        .filter((row) => row.programId === programId && row.status === 'ACTIVE')
        .reduce((total, row) => total + row.programAmountMinor, 0n),
    );
  }
}

function replyKey(key: IdempotencyKey): string {
  return [key.actorSubject, key.method, key.path, key.key].join(' ');
}
