import { programNotFound, reservationNotFound } from '../../domain/errors';
import { availableMinor } from '../../domain/program/program';
import type { Program } from '../../domain/records';
import type { AccountStore } from '../ports/account-store';
import {
  decodeCursor,
  decodeLedgerCursor,
  encodeCursor,
  encodeLedgerCursor,
} from '../queries/cursor';
import {
  presentLedgerEntry,
  presentReservation,
  type LedgerPage,
  type ReservationPage,
  type ReservationView,
} from '../views';

// Reads. None of these takes a lock, so a reader never waits for a reserve.
export class ProgramQueries {
  constructor(private readonly store: AccountStore) {}

  async program(programId: string): Promise<Program> {
    const program = await this.store.findProgram(programId);
    if (!program) {
      throw programNotFound(programId);
    }
    return program;
  }

  // Every program, newest first, a page at a time.
  async programs(input: {
    limit: number;
    cursor?: string;
  }): Promise<{ programs: Program[]; nextCursor: string | null }> {
    const after = input.cursor ? decodeCursor(input.cursor) : undefined;
    const rows = await this.store.pagePrograms({
      after,
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      programs: page.map((row) => row.program),
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor(last.cursorCreatedAt, last.program.id)
          : null,
    };
  }

  async reservation(reservationId: string): Promise<ReservationView> {
    const found = await this.store.findReservationWithProgram(reservationId);
    if (!found) {
      throw reservationNotFound(reservationId);
    }
    return presentReservation(
      found.reservation,
      found.program.currency,
      availableMinor(found.program),
    );
  }

  async reservations(input: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    limit: number;
    cursor?: string;
  }): Promise<ReservationPage> {
    const program = await this.program(input.programId);
    const after = input.cursor ? decodeCursor(input.cursor) : undefined;
    const rows = await this.store.pageReservations({
      programId: program.id,
      status: input.status,
      after,
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const available = availableMinor(program);
    const last = page.at(-1);
    return {
      data: page.map((row) =>
        presentReservation(row.reservation, program.currency, available),
      ),
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor(last.cursorCreatedAt, last.reservation.id)
          : null,
    };
  }

  async ledger(input: {
    programId: string;
    limit: number;
    cursor?: string;
  }): Promise<LedgerPage> {
    const program = await this.program(input.programId);
    const beforeSeq = input.cursor
      ? decodeLedgerCursor(input.cursor)
      : undefined;
    const rows = await this.store.pageLedger({
      programId: program.id,
      beforeSeq,
      take: input.limit + 1,
    });
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      data: page.map((row) => presentLedgerEntry(row.entry, row.createdAt)),
      nextCursor:
        rows.length > input.limit && last ? encodeLedgerCursor(last.seq) : null,
    };
  }
}
