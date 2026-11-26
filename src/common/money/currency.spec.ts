import { assertCurrency, currencyExponent } from './currency';

describe('currency', () => {
  it('accepts the shipped ISO codes and their exponents', () => {
    expect(assertCurrency('JPY')).toBe('JPY');
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('KWD')).toBe(3);
  });

  it('rejects unknown currency codes', () => {
    expect(() => assertCurrency('usd')).toThrow(/Unknown currency/);
    expect(() => assertCurrency('XXX')).toThrow(/Unknown currency/);
    expect(() => assertCurrency('US')).toThrow(/Unknown currency/);
  });
});
