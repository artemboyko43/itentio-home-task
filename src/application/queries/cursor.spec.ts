import { DomainException } from '../errors/domain.exception';
import {
  decodeCursor,
  decodeLedgerCursor,
  encodeCursor,
  encodeLedgerCursor,
} from './cursor';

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

  it('round-trips a ledger sequence', () => {
    expect(decodeLedgerCursor(encodeLedgerCursor('42'))).toBe('42');
  });

  it('rejects a reservation cursor as a ledger cursor', () => {
    const reservation = encodeCursor(
      '2026-11-26T13:13:45.322100Z',
      '1d040be1-e3f9-4400-9739-da87a67cffb6',
    );
    expect(() => decodeLedgerCursor(reservation)).toThrow(DomainException);
  });
});
