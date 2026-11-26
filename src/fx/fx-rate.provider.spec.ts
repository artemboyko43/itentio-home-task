import { effectiveRate, type StoredRate } from './fx-rate.provider';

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
