import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';
import {
  IsKnownCurrency,
  IsPositiveMinorAmount,
} from '../../common/money/constraints';

export class ReserveInvoiceDto {
  @ApiProperty({ example: 'INV-2026-0001' })
  @IsString()
  @Length(1, 128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  externalInvoiceId!: string;

  @ApiProperty({ example: '10000' })
  @IsString()
  @IsPositiveMinorAmount()
  sourceAmountMinor!: string;

  @ApiProperty({ example: 'EUR' })
  @IsString()
  @IsKnownCurrency()
  sourceCurrency!: string;
}

export class QuoteInvoiceDto {
  @ApiProperty({ example: '10000' })
  @IsString()
  @IsPositiveMinorAmount()
  sourceAmountMinor!: string;

  @ApiProperty({ example: 'EUR' })
  @IsString()
  @IsKnownCurrency()
  sourceCurrency!: string;
}
