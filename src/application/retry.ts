import { TreasuryMessageError } from '../domain/errors';
import {
  ConcurrencyConflict,
  DuplicateKey,
  TransientStoreError,
} from './errors';

const ATTEMPTS = 3;

// Runs `work` up to three times. `recover` decides what each failure means:
// a value to return, 'retry', or a throw.
export async function retrying<T>(
  work: () => Promise<T>,
  recover: (
    error: unknown,
    attempt: number,
  ) => T | 'retry' | Promise<T | 'retry'>,
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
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

// A conflict that another attempt can win: the version moved, or the
// database reported a deadlock or a serialization failure.
export function isConflict(error: unknown): boolean {
  return (
    error instanceof ConcurrencyConflict ||
    (error instanceof TransientStoreError && error.reason === 'conflict')
  );
}

export function canRetry(error: unknown, attempt: number): boolean {
  return isConflict(error) && attempt < ATTEMPTS - 1;
}

export type TreasuryOutcome = 'applied' | 'stale' | 'duplicate';

// A message that can never apply is thrown at once. A second copy of the
// event, written at the same moment, ends as a duplicate. A conflict is
// retried.
export function withTreasuryRetry(
  write: () => Promise<TreasuryOutcome>,
): Promise<TreasuryOutcome> {
  return retrying(
    () => write(),
    (error, attempt) => {
      if (error instanceof TreasuryMessageError) {
        throw error;
      }
      if (isDuplicate(error, 'inbox')) {
        return 'duplicate';
      }
      if (canRetry(error, attempt)) {
        return 'retry';
      }
      throw error;
    },
  );
}

export function isDuplicate(
  error: unknown,
  kind: DuplicateKey['kind'],
): boolean {
  return error instanceof DuplicateKey && error.kind === kind;
}
