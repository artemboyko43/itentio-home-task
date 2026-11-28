import type { PrismaClient } from '@prisma/client';

type FxSeedClient = Pick<PrismaClient, 'fxRate'>;

export const FX_DENOMINATOR = 1_000_000_000_000n;
export const FX_AS_OF = new Date('2026-11-26T00:00:00.000Z');

const FX_SEED = [
  { baseCurrency: 'EUR', quoteCurrency: 'USD', numerator: 1_085_500_000_000n },
  { baseCurrency: 'GBP', quoteCurrency: 'USD', numerator: 1_270_000_000_000n },
  { baseCurrency: 'JPY', quoteCurrency: 'USD', numerator: 6_700_000_000n },
] as const;

export async function seedFxRates(prisma: FxSeedClient): Promise<void> {
  for (const rate of FX_SEED) {
    await prisma.fxRate.upsert({
      where: {
        baseCurrency_quoteCurrency: {
          baseCurrency: rate.baseCurrency,
          quoteCurrency: rate.quoteCurrency,
        },
      },
      create: {
        ...rate,
        denominator: FX_DENOMINATOR,
        asOf: FX_AS_OF,
      },
      update: {
        numerator: rate.numerator,
        denominator: FX_DENOMINATOR,
        asOf: FX_AS_OF,
      },
    });
  }
}
