import { fxRateUnavailable, validationError } from '../errors';
import { assertCurrency, currencyExponent } from './currency';
import { RATE_SCALE, convertAcross } from './money';

export type FxQuote = {
  programAmountMinor: bigint;
  numerator: bigint;
  denominator: bigint;
  asOf: Date;
};

// The price of one major unit of the base currency, as a fraction.
export type StoredRate = {
  numerator: bigint;
  denominator: bigint;
  asOf: Date;
};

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

export function knownCurrency(code: string): string {
  try {
    return assertCurrency(code);
  } catch (error) {
    throw validationError(
      error instanceof Error ? error.message : 'Unknown currency',
    );
  }
}

// Checks a conversion before any rate is looked up. Returns a ready quote when
// the currencies match, because then no rate is needed.
export function sameCurrencyQuote(
  sourceCurrency: string,
  programCurrency: string,
  sourceAmountMinor: bigint,
  now: Date,
): FxQuote | null {
  const source = knownCurrency(sourceCurrency);
  const program = knownCurrency(programCurrency);
  if (sourceAmountMinor <= 0n) {
    throw validationError('Amount must be greater than zero.');
  }
  if (source !== program) {
    return null;
  }
  return {
    programAmountMinor: sourceAmountMinor,
    numerator: RATE_SCALE,
    denominator: RATE_SCALE,
    asOf: now,
  };
}

// Converts once, rounding up, with the decimal places of both currencies.
export function quoteWithRate(
  sourceCurrency: string,
  programCurrency: string,
  sourceAmountMinor: bigint,
  rate: StoredRate | null,
): FxQuote {
  if (!rate) {
    throw fxRateUnavailable(sourceCurrency, programCurrency);
  }
  try {
    return {
      programAmountMinor: convertAcross(
        sourceAmountMinor,
        rate.numerator,
        rate.denominator,
        currencyExponent(sourceCurrency),
        currencyExponent(programCurrency),
      ),
      numerator: rate.numerator,
      denominator: rate.denominator,
      asOf: rate.asOf,
    };
  } catch (error) {
    throw validationError(
      error instanceof Error ? error.message : 'Converted amount is invalid',
    );
  }
}
