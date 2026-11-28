import type { Prisma } from '@prisma/client';

const NUL = '\u0000';

// Postgres cannot store U+0000 in text or jsonb. A treasury payload that
// carries one must still be recorded, so the character is dropped first.
export function storableText(value: string): string {
  return value.split(NUL).join('');
}

export function storableJson(value: unknown): Prisma.InputJsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return strip(value) as Prisma.InputJsonValue;
}

function strip(value: unknown): unknown {
  if (typeof value === 'string') {
    return storableText(value);
  }
  if (Array.isArray(value)) {
    return value.map(strip);
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[storableText(key)] = strip(item);
    }
    return result;
  }
  return value;
}
