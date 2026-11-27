import { HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type Program } from '@prisma/client';
import { DomainException } from '../common/errors/domain.exception';
import {
  decodeCursor,
  decodeLedgerCursor,
  encodeCursor,
  encodeLedgerCursor,
} from '../common/http/cursor';
import { formatMinor, formatRate } from '../common/money/money';
import type { FxRateProvider } from '../fx/fx-rate.provider';
import {
  presentLedgerEntry,
  type LedgerPage,
} from '../ledger/ledger.presenter';
import { PrismaService } from '../prisma/prisma.service';
import { knownCurrency, notActive } from './account.support';
import type { OpenProgram } from './account.types';
import {
  presentReservation,
  type QuoteView,
  type ReservationPage,
  type ReservationView,
} from './reservation-view';

export async function openProgram(
  prisma: PrismaService,
  input: OpenProgram,
): Promise<Program> {
  const currency = knownCurrency(input.currency);
  const creditLimitMinor = input.creditLimitMinor;

  return prisma.$transaction(async (tx) => {
    const program = await tx.program.create({
      data: {
        id: randomUUID(),
        name: input.name,
        currency,
        creditLimitMinor,
      },
    });
    await tx.capacityLedgerEntry.create({
      data: {
        id: randomUUID(),
        programId: program.id,
        type: 'LIMIT_SET',
        reservedDeltaMinor: 0n,
        reservedAfterMinor: 0n,
        limitAfterMinor: creditLimitMinor,
        actorSubject: input.actorSubject,
        correlationId: input.correlationId,
        metadata: { creditLimitMinor: formatMinor(creditLimitMinor) },
      },
    });
    return program;
  });
}

export async function requireProgram(
  prisma: PrismaService,
  id: string,
): Promise<Program> {
  const program = await prisma.program.findUnique({ where: { id } });
  if (!program) {
    throw new DomainException(
      HttpStatus.NOT_FOUND,
      'NOT_FOUND',
      'Not found',
      `Program ${id} was not found.`,
    );
  }
  return program;
}

export async function getReservation(
  prisma: PrismaService,
  id: string,
): Promise<ReservationView> {
  const reservation = await prisma.reservation.findUnique({
    where: { id },
    include: { program: true },
  });
  if (!reservation) {
    throw new DomainException(
      HttpStatus.NOT_FOUND,
      'NOT_FOUND',
      'Not found',
      `Reservation ${id} was not found.`,
    );
  }
  return presentReservation(
    reservation,
    reservation.program.currency,
    reservation.program.creditLimitMinor - reservation.program.reservedMinor,
  );
}

export async function listReservations(
  prisma: PrismaService,
  input: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    limit: number;
    cursor?: string;
  },
): Promise<ReservationPage> {
  const program = await requireProgram(prisma, input.programId);
  const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
  const statusFilter = input.status
    ? Prisma.sql`AND status::text = ${input.status}`
    : Prisma.empty;
  const cursorFilter = cursor
    ? Prisma.sql`AND (
        created_at < CAST(${cursor.createdAt} AS timestamptz)
        OR (
          created_at = CAST(${cursor.createdAt} AS timestamptz)
          AND id < CAST(${cursor.id} AS uuid)
        )
      )`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<{ id: string; createdAt: string }[]>`
    SELECT id,
           to_char(
             created_at AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
           ) AS "createdAt"
    FROM reservations
    WHERE program_id = CAST(${program.id} AS uuid)
    ${statusFilter}
    ${cursorFilter}
    ORDER BY created_at DESC, id DESC
    LIMIT ${input.limit + 1}
  `;
  const page = rows.slice(0, input.limit);
  const records = await prisma.reservation.findMany({
    where: { id: { in: page.map((row) => row.id) } },
  });
  const byId = new Map(records.map((row) => [row.id, row]));
  const available = program.creditLimitMinor - program.reservedMinor;
  const last = page.at(-1);
  return {
    data: page.flatMap((row) => {
      const reservation = byId.get(row.id);
      return reservation
        ? [presentReservation(reservation, program.currency, available)]
        : [];
    }),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCursor(last.createdAt, last.id)
        : null,
  };
}

export async function listLedger(
  prisma: PrismaService,
  input: {
    programId: string;
    limit: number;
    cursor?: string;
  },
): Promise<LedgerPage> {
  const program = await requireProgram(prisma, input.programId);
  const cursor = input.cursor ? decodeLedgerCursor(input.cursor) : undefined;
  const cursorFilter = cursor
    ? Prisma.sql`AND seq < CAST(${cursor} AS bigint)`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<
    { id: string; seq: string; createdAt: string }[]
  >`
    SELECT id,
           seq::text AS seq,
           to_char(
             created_at AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
           ) AS "createdAt"
    FROM capacity_ledger_entries
    WHERE program_id = CAST(${program.id} AS uuid)
    ${cursorFilter}
    ORDER BY seq DESC
    LIMIT ${input.limit + 1}
  `;
  const page = rows.slice(0, input.limit);
  const records = await prisma.capacityLedgerEntry.findMany({
    where: { id: { in: page.map((row) => row.id) } },
  });
  const byId = new Map(records.map((row) => [row.id, row]));
  const last = page.at(-1);
  return {
    data: page.flatMap((row) => {
      const entry = byId.get(row.id);
      return entry ? [presentLedgerEntry(entry, row.createdAt)] : [];
    }),
    nextCursor:
      rows.length > input.limit && last ? encodeLedgerCursor(last.seq) : null,
  };
}

export async function quoteInvoice(
  prisma: PrismaService,
  fx: FxRateProvider,
  input: {
    programId: string;
    sourceCurrency: string;
    sourceAmountMinor: bigint;
  },
  now: Date,
): Promise<QuoteView> {
  const program = await requireProgram(prisma, input.programId);
  if (program.status !== 'ACTIVE') {
    throw notActive(program.id);
  }
  const quoted = await fx.quote(
    input.sourceCurrency,
    program.currency,
    input.sourceAmountMinor,
    now,
  );
  const available = program.creditLimitMinor - program.reservedMinor;
  return {
    indicative: true,
    programId: program.id,
    programCurrency: program.currency,
    sourceAmountMinor: formatMinor(input.sourceAmountMinor),
    sourceCurrency: input.sourceCurrency,
    programAmountMinor: formatMinor(quoted.programAmountMinor),
    fxRate: formatRate(quoted.numerator, quoted.denominator),
    fxAsOf: quoted.asOf.toISOString(),
    availableMinor: formatMinor(available),
    sufficient: available >= quoted.programAmountMinor,
  };
}
