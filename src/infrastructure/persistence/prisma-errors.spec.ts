import { Prisma } from '@prisma/client';
import { DuplicateKey, TransientStoreError } from '../../application/errors';
import { CapacityError } from '../../domain/errors';
import { toStoreError } from './prisma-errors';

const clientVersion = '6.19.3';

function known(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(`failed with ${code}`, {
    code,
    clientVersion,
    meta,
  });
}

describe('toStoreError', () => {
  it.each([
    ['IdempotencyRecord', ['actorSubject'], 'idempotency'],
    ['Reservation', ['programId', 'externalInvoiceId'], 'invoice'],
    ['InboxMessage', ['eventId'], 'inbox'],
    ['Program', ['id'], 'program'],
  ])('names a duplicate %s key', (modelName, target, kind) => {
    const mapped = toStoreError(known('P2002', { modelName, target }));
    expect(mapped).toBeInstanceOf(DuplicateKey);
    expect(mapped).toMatchObject({ kind });
  });

  it.each(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028'])(
    'calls %s a store that is not answering',
    (code) => {
      expect(toStoreError(known(code))).toMatchObject({
        name: 'TransientStoreError',
        reason: 'unavailable',
      });
    },
  );

  it('reads the code of a client that cannot start', () => {
    const error = new Prisma.PrismaClientInitializationError(
      "Can't reach database server",
      clientVersion,
      'P1001',
    );
    expect(toStoreError(error)).toMatchObject({ reason: 'unavailable' });
  });

  it('calls a deadlock or a serialization failure a conflict', () => {
    expect(toStoreError(known('P2034'))).toMatchObject({ reason: 'conflict' });
    expect(toStoreError(known('P2010', { code: '40P01' }))).toMatchObject({
      reason: 'conflict',
    });
    expect(toStoreError(known('P2010', { code: '40001' }))).toMatchObject({
      reason: 'conflict',
    });
  });

  it('passes everything else through untouched', () => {
    const business = new CapacityError('NOT_FOUND', 'Not found', 'gone');
    const plain = new Error('boom');
    const other = known('P2003');
    expect(toStoreError(business)).toBe(business);
    expect(toStoreError(plain)).toBe(plain);
    expect(toStoreError(other)).toBe(other);
    expect(toStoreError(other)).not.toBeInstanceOf(TransientStoreError);
  });
});
