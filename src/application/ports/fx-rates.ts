import type { StoredRate } from '../../domain/money/fx';

export const FX_RATE_SOURCE = Symbol('FX_RATE_SOURCE');

// The stored price of one major unit of `base` in `quote`, if there is one.
export interface FxRateSource {
  findRate(base: string, quote: string): Promise<StoredRate | null>;
}
