import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../errors/domain.exception';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString(
    'base64url',
  );
}

export function decodeCursor(cursor: string): {
  createdAt: string;
  id: string;
} {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('cursor');
    }
    const createdAt =
      'createdAt' in parsed && typeof parsed.createdAt === 'string'
        ? parsed.createdAt
        : '';
    const id = 'id' in parsed && typeof parsed.id === 'string' ? parsed.id : '';
    if (
      !INSTANT.test(createdAt) ||
      Number.isNaN(Date.parse(createdAt)) ||
      !UUID.test(id)
    ) {
      throw new Error('cursor');
    }
    return { createdAt, id };
  } catch (error) {
    if (error instanceof DomainException) {
      throw error;
    }
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Validation error',
      'cursor is invalid.',
    );
  }
}
