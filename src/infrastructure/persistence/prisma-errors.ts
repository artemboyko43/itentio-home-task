import { Prisma } from '@prisma/client';
import {
  DuplicateKey,
  TransientStoreError,
  type DuplicateKind,
} from '../../application/errors';

// A deadlock or a serialization failure. Another attempt can win.
const CONFLICT_CODES = new Set(['40P01', '40001', 'P2034']);

// The database is not answering just now: connection lost or refused, an
// operation timeout, or a busy pool. Only a later attempt can help.
const UNAVAILABLE_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2028',
]);

const UNAVAILABLE_TEXT =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|timeout|closed the connection|Connection terminated/i;

// Turns a Prisma or Postgres error into the store error the use cases know.
// Anything else passes through untouched, including the errors use cases
// throw themselves inside a transaction.
export function toStoreError(error: unknown): unknown {
  const duplicate = duplicateKind(error);
  if (duplicate) {
    return new DuplicateKey(duplicate, { cause: error });
  }
  if (!isPrismaError(error)) {
    return error;
  }
  const codes = errorCodes(error);
  const message = error instanceof Error ? error.message : String(error);
  if (codes.some((code) => CONFLICT_CODES.has(code))) {
    return new TransientStoreError('conflict', message, { cause: error });
  }
  if (
    codes.some((code) => UNAVAILABLE_CODES.has(code)) ||
    UNAVAILABLE_TEXT.test(message)
  ) {
    return new TransientStoreError('unavailable', message, { cause: error });
  }
  return error;
}

function isPrismaError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientRustPanicError
  );
}

// Every code the error carries: Prisma's own, the code of a client that
// cannot start, and the Postgres code a raw query failure keeps in meta.
function errorCodes(error: unknown): string[] {
  if (!error || typeof error !== 'object') {
    return [];
  }
  const codes: string[] = [];
  if ('code' in error && typeof error.code === 'string') {
    codes.push(error.code);
  }
  if ('errorCode' in error && typeof error.errorCode === 'string') {
    codes.push(error.errorCode);
  }
  if (
    'meta' in error &&
    error.meta &&
    typeof error.meta === 'object' &&
    'code' in error.meta &&
    typeof error.meta.code === 'string'
  ) {
    codes.push(error.meta.code);
  }
  return codes;
}

function duplicateKind(error: unknown): DuplicateKind | undefined {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return undefined;
  }
  const model =
    typeof error.meta?.modelName === 'string' ? error.meta.modelName : '';
  const rawTarget = error.meta?.target;
  const target = Array.isArray(rawTarget)
    ? rawTarget.filter((item): item is string => typeof item === 'string')
    : typeof rawTarget === 'string'
      ? [rawTarget]
      : [];
  const names = (...fields: string[]): boolean =>
    fields.some((field) => target.includes(field));

  if (model === 'IdempotencyRecord' || names('actorSubject', 'actor_subject')) {
    return 'idempotency';
  }
  if (
    model === 'Reservation' ||
    names('externalInvoiceId', 'external_invoice_id')
  ) {
    return 'invoice';
  }
  if (model === 'InboxMessage' || names('eventId', 'event_id')) {
    return 'inbox';
  }
  if (model === 'Program') {
    return 'program';
  }
  return 'other';
}
