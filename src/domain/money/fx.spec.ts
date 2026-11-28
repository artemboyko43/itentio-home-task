import { effectiveRate, type StoredRate } from './fx-rate.provider';
import { StaticFxRateProvider } from './static-fx-rate.provider';

const asOf = new Date('2026-11-26T00:00:00.000Z');
const stored: StoredRate = {
  numerator: 1_085_500_000_000n,
  denominator: 10n ** 12n,
  asOf,
};

describe('effectiveRate', () => {
  it('uses a direct row and swaps an inverse row', () => {
    expect(effectiveRate(stored, null)).toEqual(stored);
    expect(effectiveRate(null, stored)).toEqual({
      numerator: stored.denominator,
      denominator: stored.numerator,
      asOf,
    });
    expect(effectiveRate(null, null)).toBeNull();
  });
});

describe('StaticFxRateProvider', () => {
  const now = new Date('2026-11-26T12:00:00.000Z');

  it('stamps a same-currency quote with the caller clock', async () => {
    const quote = await provider(null).quote('USD', 'USD', 1000n, now);

    expect(quote).toEqual({
      programAmountMinor: 1000n,
      numerator: 10n ** 12n,
      denominator: 10n ** 12n,
      asOf: now,
    });
  });

  it('turns one million yen into 670000 dollar cents', async () => {
    const quote = await provider({
      numerator: 6_700_000_000n,
      denominator: 10n ** 12n,
      asOf,
    }).quote('JPY', 'USD', 1_000_000n, now);

    expect(quote.programAmountMinor).toBe(670_000n);
    expect(quote.numerator).toBe(6_700_000_000n);
    expect(quote.denominator).toBe(10n ** 12n);
  });

  it('inverts the yen rate when the program currency is yen', async () => {
    const findUnique = jest.fn(
      ({
        where,
      }: {
        where: {
          baseCurrency_quoteCurrency: {
            baseCurrency: string;
            quoteCurrency: string;
          };
        };
      }) => {
        const pair = where.baseCurrency_quoteCurrency;
        if (pair.baseCurrency === 'JPY' && pair.quoteCurrency === 'USD') {
          return Promise.resolve({
            numerator: 6_700_000_000n,
            denominator: 10n ** 12n,
            asOf,
          });
        }
        return Promise.resolve(null);
      },
    );
    const quote = await new StaticFxRateProvider({
      fxRate: { findUnique },
    } as never).quote('USD', 'JPY', 670_000n, now);

    expect(quote.programAmountMinor).toBe(1_000_000n);
    expect(quote.numerator).toBe(10n ** 12n);
    expect(quote.denominator).toBe(6_700_000_000n);
  });
});

function provider(row: StoredRate | null): StaticFxRateProvider {
  return new StaticFxRateProvider({
    fxRate: { findUnique: jest.fn().mockResolvedValue(row) },
  } as never);
}
