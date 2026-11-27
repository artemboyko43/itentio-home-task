import { HttpStatus, Injectable } from '@nestjs/common';
import { DomainException } from '../common/errors/domain.exception';
import { assertCurrency, currencyExponent } from '../common/money/currency';
import { RATE_SCALE, convertAcross } from '../common/money/money';
import { PrismaService } from '../prisma/prisma.service';
import {
  effectiveRate,
  type FxQuote,
  type StoredRate,
} from './fx-rate.provider';

@Injectable()
export class StaticFxRateProvider {
  constructor(private readonly prisma: PrismaService) {}

  async quote(
    sourceCurrency: string,
    programCurrency: string,
    sourceAmountMinor: bigint,
    now: Date,
  ): Promise<FxQuote> {
    const source = knownCurrency(sourceCurrency);
    const program = knownCurrency(programCurrency);
    if (sourceAmountMinor <= 0n) {
      throw new DomainException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Validation error',
        'Amount must be greater than zero.',
      );
    }
    if (source === program) {
      return {
        programAmountMinor: sourceAmountMinor,
        numerator: RATE_SCALE,
        denominator: RATE_SCALE,
        asOf: now,
      };
    }

    const direct = await this.findRate(source, program);
    const inverse = direct ? null : await this.findRate(program, source);
    const rate = effectiveRate(direct, inverse);
    if (!rate) {
      throw new DomainException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'FX_RATE_UNAVAILABLE',
        'FX rate unavailable',
        `No FX rate is available from ${source} to ${program}.`,
      );
    }
    return this.toQuote(source, program, sourceAmountMinor, rate);
  }

  private async findRate(
    baseCurrency: string,
    quoteCurrency: string,
  ): Promise<StoredRate | null> {
    const row = await this.prisma.fxRate.findUnique({
      where: {
        baseCurrency_quoteCurrency: { baseCurrency, quoteCurrency },
      },
    });
    if (!row) {
      return null;
    }
    return {
      numerator: row.numerator,
      denominator: row.denominator,
      asOf: row.asOf,
    };
  }

  private toQuote(
    sourceCurrency: string,
    programCurrency: string,
    sourceAmountMinor: bigint,
    rate: StoredRate,
  ): FxQuote {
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
      const detail =
        error instanceof Error ? error.message : 'Converted amount is invalid';
      throw new DomainException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Validation error',
        detail,
      );
    }
  }
}

function knownCurrency(code: string): string {
  try {
    return assertCurrency(code);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown currency';
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Validation error',
      detail,
    );
  }
}
