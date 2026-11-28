import {
  ceilDiv,
  convert,
  convertAcross,
  formatMinor,
  formatRate,
  impliedRate,
  parseMinor,
} from './money';

const SCALE = 10n ** 12n;
const EUR_USD = 1_085_500_000_000n;

describe('money', () => {
  it('parses a digit string and rejects JSON numbers and other shapes', () => {
    expect(parseMinor('0')).toBe(0n);
    expect(parseMinor('10000')).toBe(10000n);
    expect(parseMinor('9223372036854775807')).toBe(9223372036854775807n);

    expect(() => parseMinor(10000)).toThrow(/string/);
    expect(() => parseMinor('10.5')).toThrow(/string/);
    expect(() => parseMinor('-1')).toThrow(/string/);
    expect(() => parseMinor('')).toThrow(/string/);
    expect(() => parseMinor('9223372036854775808')).toThrow(/64-bit/);
  });

  it('formats minor units as a decimal string', () => {
    expect(formatMinor(10855n)).toBe('10855');
    expect(formatMinor(-10855n)).toBe('-10855');
  });

  it('ceil-divides positive integers', () => {
    expect(ceilDiv(0n, 10n)).toBe(0n);
    expect(ceilDiv(10n, 5n)).toBe(2n);
    expect(ceilDiv(1n, 2n)).toBe(1n);
    expect(() => ceilDiv(-1n, 2n)).toThrow(/non-negative/);
  });

  it('converts same-currency amounts without rounding', () => {
    expect(convert(10000n, SCALE, SCALE)).toBe(10000n);
  });

  it('ceilings a rate that does not divide evenly', () => {
    expect(convert(10000n, EUR_USD, SCALE)).toBe(10855n);
    expect(convert(10000n, 1_085_510_000_000n, SCALE)).toBe(10856n);
  });

  it('inverts the worked EUR/USD rate back to the source amount', () => {
    expect(convert(10855n, SCALE, EUR_USD)).toBe(10000n);
  });

  it('scales a major-unit rate by the currency exponents', () => {
    const jpyUsd = 6_700_000_000n;
    expect(convertAcross(1_000_000n, jpyUsd, SCALE, 0, 2)).toBe(670_000n);
    expect(convertAcross(670_000n, SCALE, jpyUsd, 2, 0)).toBe(1_000_000n);
    expect(convertAcross(1000n, 3_250_000_000_000n, SCALE, 3, 2)).toBe(325n);
    expect(convertAcross(10000n, EUR_USD, SCALE, 2, 2)).toBe(10855n);
  });

  it('derives the rate a treasury amount implies, on the 12-digit scale', () => {
    expect(impliedRate(10000n, 2, 10855n, 2)).toEqual({
      numerator: EUR_USD,
      denominator: SCALE,
    });
    expect(impliedRate(15n, 2, 15n, 2)).toEqual({
      numerator: SCALE,
      denominator: SCALE,
    });
    expect(impliedRate(1_000_000n, 0, 670_000n, 2)).toEqual({
      numerator: 6_700_000_000n,
      denominator: SCALE,
    });
    const odd = impliedRate(25000n, 2, 27138n, 2);
    expect(convertAcross(25000n, odd.numerator, odd.denominator, 2, 2)).toBe(
      27138n,
    );
  });

  it('falls back to an exact fraction when the scaled rate does not fit', () => {
    expect(impliedRate(1n, 3, 9_000_000_000n, 0)).toEqual({
      numerator: 9_000_000_000_000n,
      denominator: 1n,
    });
    expect(impliedRate(9_000_000_000_000_000n, 0, 1n, 0)).toEqual({
      numerator: 1n,
      denominator: 9_000_000_000_000_000n,
    });
    expect(() => impliedRate(1n, 3, 9_000_000_000_000_000_000n, 0)).toThrow(
      /64-bit/,
    );
    expect(() => impliedRate(0n, 2, 1n, 2)).toThrow(/positive/);
  });

  it('formats a rate to 12 decimal places, half away from zero', () => {
    expect(formatRate(EUR_USD, SCALE)).toBe('1.085500000000');
    expect(formatRate(6_700_000_000n, SCALE)).toBe('0.006700000000');
    expect(formatRate(SCALE, SCALE)).toBe('1.000000000000');
    expect(formatRate(2n, 3n)).toBe('0.666666666667');
  });
});
