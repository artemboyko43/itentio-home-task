import { HttpStatus, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { DomainException } from '../common/errors/domain.exception';
import { assertCurrency } from '../common/money/currency';
import { formatMinor } from '../common/money/money';
import type { Clock } from './clock';
import { PrismaService } from '../prisma/prisma.service';
import { TreasuryMessageError } from '../treasury/treasury-message.error';
import type { ReservationView } from './reservation-view';
import type {
  IdempotentCall,
  LimitUpdateOutcome,
  LockedProgram,
  StoredResponse,
} from './account.types';

export type AccountContext = {
  prisma: PrismaService;
  clock: Clock;
  logger: Logger;
};

export const capacityTransaction = {
  timeout: 20_000,
  maxWait: 5_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
} as const;

export class VersionMismatchError extends Error {
  constructor() {
    super('program version mismatch');
  }
}

export async function retrying<T>(
  work: () => Promise<T>,
  recover: (error: unknown, attempt: number) => Promise<T | 'retry'>,
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await work();
    } catch (error) {
      const recovered = await recover(error, attempt);
      if (recovered !== 'retry') {
        return recovered;
      }
      last = error;
    }
  }
  throw last;
}

export async function withTreasuryRetry(
  write: (createIfMissing: boolean) => Promise<LimitUpdateOutcome>,
): Promise<LimitUpdateOutcome> {
  return retrying(
    () => write(true),
    async (error, attempt) => {
      if (error instanceof TreasuryMessageError) {
        throw error;
      }
      if (isProgramConflict(error)) {
        try {
          return await write(false);
        } catch (retryError) {
          if (isInboxConflict(retryError)) {
            return 'duplicate';
          }
          if (isRetryable(retryError) && attempt < 2) {
            return 'retry';
          }
          throw retryError;
        }
      }
      if (isInboxConflict(error)) {
        return 'duplicate';
      }
      if (isRetryable(error) && attempt < 2) {
        return 'retry';
      }
      throw error;
    },
  );
}

export function asMinor(value: bigint | number | string): bigint {
  return typeof value === 'bigint' ? value : BigInt(value);
}

export function knownCurrency(code: string): string {
  try {
    return assertCurrency(code);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown currency';
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Validation error',
      detail,
    );
  }
}

export function notActive(programId: string): DomainException {
  return new DomainException(
    HttpStatus.CONFLICT,
    'PROGRAM_NOT_ACTIVE',
    'Program not active',
    `Program ${programId} is not active.`,
  );
}

export function missingReservation(id: string): DomainException {
  return new DomainException(
    HttpStatus.NOT_FOUND,
    'NOT_FOUND',
    'Not found',
    `Reservation ${id} was not found.`,
  );
}

export function invoiceReserved(
  programId: string,
  externalInvoiceId: string,
): DomainException {
  return new DomainException(
    HttpStatus.CONFLICT,
    'INVOICE_ALREADY_RESERVED',
    'Invoice already reserved',
    `Invoice ${externalInvoiceId} was already reserved on program ${programId}. A released invoice cannot be reserved again.`,
  );
}

export function insufficient(
  programId: string,
  available: bigint,
  needed: bigint,
): DomainException {
  return new DomainException(
    HttpStatus.CONFLICT,
    'INSUFFICIENT_CAPACITY',
    'Insufficient capacity',
    `Program ${programId} has ${formatMinor(available)} minor units available, reservation needs ${formatMinor(needed)}.`,
  );
}

export async function lockProgram(
  tx: Prisma.TransactionClient,
  programId: string,
): Promise<LockedProgram> {
  const rows = await tx.$queryRaw<LockedProgram[]>`
    SELECT id,
           currency,
           credit_limit_minor AS "creditLimitMinor",
           reserved_minor AS "reservedMinor",
           status,
           limit_sequence AS "limitSequence",
           snapshot_sequence AS "snapshotSequence",
           snapshot_as_of AS "snapshotAsOf",
           version
    FROM programs
    WHERE id = CAST(${programId} AS uuid)
    FOR UPDATE
  `;
  const locked = rows[0];
  if (!locked) {
    throw new DomainException(
      HttpStatus.NOT_FOUND,
      'NOT_FOUND',
      'Not found',
      `Program ${programId} was not found.`,
    );
  }
  return locked;
}

export function idempotencyWhere(input: IdempotentCall): {
  actorSubject: string;
  method: string;
  path: string;
  key: string;
} {
  return {
    actorSubject: input.actorSubject,
    method: input.method,
    path: input.path,
    key: input.idempotencyKey,
  };
}

export function idempotencyData(
  input: IdempotentCall,
  responseStatus: number,
  body: ReservationView,
): {
  id: string;
  actorSubject: string;
  key: string;
  method: string;
  path: string;
  requestHash: string;
  responseStatus: number;
  responseBody: ReservationView;
} {
  return {
    id: randomUUID(),
    actorSubject: input.actorSubject,
    key: input.idempotencyKey,
    method: input.method,
    path: input.path,
    requestHash: input.requestHash,
    responseStatus,
    responseBody: body,
  };
}

export function replyFromRecord(
  existing: {
    requestHash: string;
    responseStatus: number;
    responseBody: unknown;
  },
  requestHash: string,
): StoredResponse {
  if (existing.requestHash !== requestHash) {
    throw new DomainException(
      HttpStatus.CONFLICT,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency conflict',
      'Idempotency-Key was already used with a different request.',
    );
  }
  return {
    status: existing.responseStatus,
    body: existing.responseBody as ReservationView,
    replayed: true,
  };
}

export type InboxClaim = 'new' | 'failed' | 'duplicate';

export async function lockInbox(
  tx: Prisma.TransactionClient,
  eventId: string,
): Promise<InboxClaim> {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status::text AS status
    FROM inbox_messages
    WHERE event_id = ${eventId}
    FOR UPDATE
  `;
  const status = rows[0]?.status;
  if (!status) {
    return 'new';
  }
  return status === 'FAILED' ? 'failed' : 'duplicate';
}

export async function saveInbox(
  tx: Prisma.TransactionClient,
  data: Prisma.InboxMessageUncheckedCreateInput,
  claim: InboxClaim,
): Promise<void> {
  if (claim === 'failed') {
    await tx.inboxMessage.update({
      where: { eventId: data.eventId },
      data: {
        topic: data.topic,
        eventType: data.eventType,
        sequence: data.sequence,
        programId: data.programId,
        status: data.status,
        error: null,
        payload: data.payload ?? {},
        processedAt: data.processedAt,
      },
    });
    return;
  }
  await tx.inboxMessage.create({ data });
}

export function inboxData(
  input: {
    eventId: string;
    topic: string;
    sequence: bigint;
    programId: string;
    payload: Prisma.InputJsonValue;
  },
  eventType: 'LIMIT_UPDATE' | 'RECONCILIATION',
  status: 'APPLIED' | 'IGNORED_STALE',
  processedAt: Date,
): Prisma.InboxMessageUncheckedCreateInput {
  return {
    eventId: input.eventId,
    topic: input.topic,
    eventType,
    sequence: input.sequence,
    programId: input.programId,
    status,
    payload: input.payload,
    processedAt,
  };
}

function uniqueConstraint(error: unknown): {
  model: string;
  target: string[];
} | null {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return null;
  }
  const model =
    typeof error.meta?.modelName === 'string' ? error.meta.modelName : '';
  const rawTarget = error.meta?.target;
  const target = Array.isArray(rawTarget)
    ? rawTarget.filter((item): item is string => typeof item === 'string')
    : typeof rawTarget === 'string'
      ? [rawTarget]
      : [];
  return { model, target };
}

export function isProgramConflict(error: unknown): boolean {
  return uniqueConstraint(error)?.model === 'Program';
}

export function isInboxConflict(error: unknown): boolean {
  const unique = uniqueConstraint(error);
  if (!unique) {
    return false;
  }
  return (
    unique.model === 'InboxMessage' ||
    unique.target.includes('eventId') ||
    unique.target.includes('event_id')
  );
}

export function uniqueKind(
  error: unknown,
): 'idempotency' | 'invoice' | undefined {
  const unique = uniqueConstraint(error);
  if (!unique) {
    return undefined;
  }
  if (
    unique.model === 'IdempotencyRecord' ||
    unique.target.includes('actorSubject') ||
    unique.target.includes('actor_subject')
  ) {
    return 'idempotency';
  }
  if (
    unique.model === 'Reservation' ||
    unique.target.includes('externalInvoiceId') ||
    unique.target.includes('external_invoice_id')
  ) {
    return 'invoice';
  }
  return undefined;
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof VersionMismatchError) {
    return true;
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  ) {
    return true;
  }
  return postgresCode(error) === '40P01' || postgresCode(error) === '40001';
}

function postgresCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  if (
    'code' in error &&
    typeof error.code === 'string' &&
    /^\d/.test(error.code)
  ) {
    return error.code;
  }
  if (
    'meta' in error &&
    error.meta &&
    typeof error.meta === 'object' &&
    'code' in error.meta &&
    typeof error.meta.code === 'string'
  ) {
    return error.meta.code;
  }
  return undefined;
}
