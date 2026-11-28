// Errors a store raises, in words the use cases understand. The adapter turns
// its own driver errors into these, so nothing above it knows the driver.

// The program row changed between reading and writing. Safe to retry.
export class ConcurrencyConflict extends Error {
  constructor() {
    super('program version mismatch');
    this.name = 'ConcurrencyConflict';
  }
}

export type DuplicateKind =
  'idempotency' | 'invoice' | 'inbox' | 'program' | 'other';

// A unique key was already taken.
export class DuplicateKey extends Error {
  constructor(
    readonly kind: DuplicateKind,
    options?: { cause?: unknown },
  ) {
    super(`duplicate ${kind}`, options);
    this.name = 'DuplicateKey';
  }
}

// The store could not answer just now. `conflict` is a deadlock or a
// serialization failure, which a use case retries at once. `unavailable` is a
// lost connection, a timeout, or a busy pool, which only a later delivery can
// fix.
export class TransientStoreError extends Error {
  constructor(
    readonly reason: 'conflict' | 'unavailable',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'TransientStoreError';
  }
}
