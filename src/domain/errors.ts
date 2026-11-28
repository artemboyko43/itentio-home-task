// A business rule said no. The code is stable and part of the API; the HTTP
// layer decides which status each code becomes.
export type CapacityErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'PROGRAM_NOT_ACTIVE'
  | 'INVOICE_ALREADY_RESERVED'
  | 'INSUFFICIENT_CAPACITY'
  | 'IDEMPOTENCY_CONFLICT'
  | 'FX_RATE_UNAVAILABLE'
  | 'INTERNAL';

export const INTERNAL_DETAIL = 'The server could not complete the request.';

export class CapacityError extends Error {
  constructor(
    readonly code: CapacityErrorCode,
    readonly title: string,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'CapacityError';
  }
}

// A treasury message that can never be applied, whatever we retry. It goes to
// the dead-letter topic.
export class TreasuryMessageError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly eventId?: string,
  ) {
    super(message);
    this.name = 'TreasuryMessageError';
  }
}

// Treasury only updates programs we already hold. A message for any other id
// is a mistake somewhere, and it must be seen, not quietly turned into a new
// program.
export function unknownProgram(
  programId: string,
  eventId: string,
): TreasuryMessageError {
  return new TreasuryMessageError(
    'PROGRAM_NOT_FOUND',
    `Program ${programId} was not found.`,
    eventId,
  );
}

export function validationError(detail: string): CapacityError {
  return new CapacityError('VALIDATION_ERROR', 'Validation error', detail);
}

export function programNotFound(programId: string): CapacityError {
  return new CapacityError(
    'NOT_FOUND',
    'Not found',
    `Program ${programId} was not found.`,
  );
}

export function reservationNotFound(reservationId: string): CapacityError {
  return new CapacityError(
    'NOT_FOUND',
    'Not found',
    `Reservation ${reservationId} was not found.`,
  );
}

export function programNotActive(programId: string): CapacityError {
  return new CapacityError(
    'PROGRAM_NOT_ACTIVE',
    'Program not active',
    `Program ${programId} is not active.`,
  );
}

export function invoiceAlreadyReserved(
  programId: string,
  externalInvoiceId: string,
): CapacityError {
  return new CapacityError(
    'INVOICE_ALREADY_RESERVED',
    'Invoice already reserved',
    `Invoice ${externalInvoiceId} was already reserved on program ${programId}. A released invoice cannot be reserved again.`,
  );
}

export function insufficientCapacity(
  programId: string,
  available: bigint,
  needed: bigint,
): CapacityError {
  return new CapacityError(
    'INSUFFICIENT_CAPACITY',
    'Insufficient capacity',
    `Program ${programId} has ${available.toString()} minor units available, reservation needs ${needed.toString()}.`,
  );
}

export function idempotencyConflict(): CapacityError {
  return new CapacityError(
    'IDEMPOTENCY_CONFLICT',
    'Idempotency conflict',
    'Idempotency-Key was already used with a different request.',
  );
}

export function fxRateUnavailable(
  sourceCurrency: string,
  programCurrency: string,
): CapacityError {
  return new CapacityError(
    'FX_RATE_UNAVAILABLE',
    'FX rate unavailable',
    `No FX rate is available from ${sourceCurrency} to ${programCurrency}.`,
  );
}

export function internalError(): CapacityError {
  return new CapacityError(
    'INTERNAL',
    'Internal server error',
    INTERNAL_DETAIL,
  );
}
