import { parseSnapshot } from './snapshot';
import { TreasuryMessageError } from './treasury-message.error';

const eventId = '7c2a9b10-2222-4333-8444-555566667777';

function payload(reservations: unknown[]): Record<string, unknown> {
  return {
    asOf: '2026-11-26T10:00:00.000Z',
    currency: 'USD',
    creditLimitMinor: '100',
    limitSequence: '1',
    status: 'ACTIVE',
    reservations,
  };
}

describe('snapshot payload', () => {
  it('parses a reservation and keeps an omitted source off the row', () => {
    const parsed = parseSnapshot(
      payload([
        {
          externalInvoiceId: 'INV-1',
          programAmountMinor: '30',
          sourceAmountMinor: '30',
          sourceCurrency: 'USD',
        },
        { externalInvoiceId: 'INV-2', programAmountMinor: '10' },
      ]),
      eventId,
    );

    expect(parsed.asOf.toISOString()).toBe('2026-11-26T10:00:00.000Z');
    expect(parsed.reservations).toEqual([
      {
        externalInvoiceId: 'INV-1',
        programAmountMinor: 30n,
        source: { sourceAmountMinor: 30n, sourceCurrency: 'USD' },
      },
      { externalInvoiceId: 'INV-2', programAmountMinor: 10n },
    ]);
  });

  it('rejects a repeated invoice id', () => {
    expect(() =>
      parseSnapshot(
        payload([
          { externalInvoiceId: 'INV-1', programAmountMinor: '30' },
          { externalInvoiceId: 'INV-1', programAmountMinor: '10' },
        ]),
        eventId,
      ),
    ).toThrow(TreasuryMessageError);
  });

  it('rejects more than 5000 reservations', () => {
    const reservations = Array.from({ length: 5001 }, (_, index) => ({
      externalInvoiceId: `INV-${index}`,
      programAmountMinor: '1',
    }));

    expect(() => parseSnapshot(payload(reservations), eventId)).toThrow(
      TreasuryMessageError,
    );
  });

  it('rejects a zero reservation amount', () => {
    expect(() =>
      parseSnapshot(
        payload([{ externalInvoiceId: 'INV-1', programAmountMinor: '0' }]),
        eventId,
      ),
    ).toThrow(TreasuryMessageError);
  });
});
