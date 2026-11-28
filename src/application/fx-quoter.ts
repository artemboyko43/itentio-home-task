import {
  effectiveRate,
  quoteWithRate,
  sameCurrencyQuote,
  type FxQuote,
} from '../domain/money/fx';
import type { FxRateSource } from './ports/fx-rates';

// Prices an invoice in the program currency. A stored rate is used as it is,
// or turned around when only the opposite pair is stored.
export class FxQuoter {
  constructor(private readonly rates: FxRateSource) {}

  async quote(
    sourceCurrency: string,
    programCurrency: string,
    sourceAmountMinor: bigint,
    now: Date,
  ): Promise<FxQuote> {
    const same = sameCurrencyQuote(
      sourceCurrency,
      programCurrency,
      sourceAmountMinor,
      now,
    );
    if (same) {
      return same;
    }
    const direct = await this.rates.findRate(sourceCurrency, programCurrency);
    const inverse = direct
      ? null
      : await this.rates.findRate(programCurrency, sourceCurrency);
    return quoteWithRate(
      sourceCurrency,
      programCurrency,
      sourceAmountMinor,
      effectiveRate(direct, inverse),
    );
  }
}
