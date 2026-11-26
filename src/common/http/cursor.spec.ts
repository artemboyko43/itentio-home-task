import { DomainException } from '../errors/domain.exception';
import { decodeCursor, encodeCursor } from './cursor';

describe('cursor', () => {
  it('round-trips a createdAt and id', () => {
    const createdAt = '2026-11-26T13:13:45.322100Z';
    const id = '1d040be1-e3f9-4400-9739-da87a67cffb6';

    expect(decodeCursor(encodeCursor(createdAt, id))).toEqual({
      createdAt,
      id,
    });
  });

  it('rejects a cursor that is not the expected payload', () => {
    expect(() => decodeCursor('not-a-cursor')).toThrow(DomainException);
  });
});
