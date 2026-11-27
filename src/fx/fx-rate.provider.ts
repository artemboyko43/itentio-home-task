export type FxQuote = {
  programAmountMinor: bigint;
  numerator: bigint;
  denominator: bigint;
  asOf: Date;
};

export type StoredRate = {
  numerator: bigint;
  denominator: bigint;
  asOf: Date;
};

export const FX_RATE_PROVIDER = Symbol('FX_RATE_PROVIDER');

export interface FxRateProvider {
  quote(
    sourceCurrency: string,
    programCurrency: string,
    sourceAmountMinor: bigint,
    now: Date,
  ): Promise<FxQuote>;
}

export function effectiveRate(
  direct: StoredRate | null,
  inverse: StoredRate | null,
): StoredRate | null {
  if (direct) {
    return direct;
  }
  if (inverse) {
    return {
      numerator: inverse.denominator,
      denominator: inverse.numerator,
      asOf: inverse.asOf,
    };
  }
  return null;
}
