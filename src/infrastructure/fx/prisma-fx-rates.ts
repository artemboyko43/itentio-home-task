import { Injectable } from '@nestjs/common';
import type { FxRateSource } from '../../application/ports/fx-rates';
import type { StoredRate } from '../../domain/money/fx';
import { PrismaService } from '../persistence/prisma.service';
import { toStoreError } from '../persistence/prisma-errors';

// The rates seeded into Postgres. A real feed would implement the same port.
@Injectable()
export class PrismaFxRates implements FxRateSource {
  constructor(private readonly prisma: PrismaService) {}

  async findRate(base: string, quote: string): Promise<StoredRate | null> {
    try {
      const row = await this.prisma.fxRate.findUnique({
        where: {
          baseCurrency_quoteCurrency: {
            baseCurrency: base,
            quoteCurrency: quote,
          },
        },
      });
      return row
        ? {
            numerator: row.numerator,
            denominator: row.denominator,
            asOf: row.asOf,
          }
        : null;
    } catch (error) {
      throw toStoreError(error);
    }
  }
}
