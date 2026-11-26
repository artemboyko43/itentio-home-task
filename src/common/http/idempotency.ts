import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../errors/domain.exception';

export function hashRequest(body: unknown): string {
  return createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

export function requireIdempotencyKey(
  value: string | string[] | undefined,
): string {
  const key = Array.isArray(value) ? value[0] : value;
  if (typeof key !== 'string' || key.length < 8 || key.length > 200) {
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Validation error',
      'Idempotency-Key must be 8 to 200 characters.',
    );
  }
  return key;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortKeys(record[key]);
    }
    return sorted;
  }
  return value;
}
