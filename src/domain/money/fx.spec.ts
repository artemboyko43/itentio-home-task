import { CapacityError } from '../errors';
import {
  effectiveRate,
  quoteWithRate,
  sameCurrencyQuote,
  type StoredRate,
} from './fx';

const asOf = new Date('2026-11-26T00:00:00.000Z');
const now = new Date('2026-11-26T12:00:00.000Z');
const stored: StoredRate = {
  numerator: 1_085_500_000_000n,
  denominator: 10n ** 12n,
  asOf,
};

describe('fx', () => {
  it('uses a direct row and swaps an inverse row', () => {
    expect(effectiveRate(stored, null)).toEqual(stored);
    expect(effectiveRate(null, stored)).toEqual({
      numerator: stored.denominator,
      denominator: stored.numerator,
      asOf,
    });
    expect(effectiveRate(null, null)).toBeNull();
  });

  it('stamps a same-currency quote with the service clock', () => {
    expect(sameCurrencyQuote('USD', 'USD', 1000n, now)).toEqual({
      programAmountMinor: 1000n,
      numerator: 10n ** 12n,
      denominator: 10n ** 12n,
      asOf: now,
    });
    expect(sameCurrencyQuote('EUR', 'USD', 1000n, now)).toBeNull();
  });

  it('refuses an unknown currency and a zero amount', () => {
    expect(() => sameCurrencyQuote('XXX', 'USD', 1n, now)).toThrow(
      CapacityError,
    );
    expect(() => sameCurrencyQuote('USD', 'USD', 0n, now)).toThrow(
      /greater than zero/,
    );
  });

  it('turns one million yen into 670000 dollar cents', () => {
    const quote = quoteWithRate('JPY', 'USD', 1_000_000n, {
      numerator: 6_700_000_000n,
      denominator: 10n ** 12n,
      asOf,
    });
    expect(quote.programAmountMinor).toBe(670_000n);
    expect(quote.asOf).toBe(asOf);
  });

  it('says the rate is unavailable when there is none', () => {
    try {
      quoteWithRate('KWD', 'USD', 1000n, null);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'FX_RATE_UNAVAILABLE',
        detail: 'No FX rate is available from KWD to USD.',
      });
    }
  });
});
