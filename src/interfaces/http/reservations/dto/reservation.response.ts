import { ApiProperty } from '@nestjs/swagger';

export class ReservationResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  programId!: string;

  @ApiProperty({ example: 'INV-2026-0001' })
  externalInvoiceId!: string;

  @ApiProperty({ enum: ['ACTIVE', 'RELEASED'] })
  status!: 'ACTIVE' | 'RELEASED';

  @ApiProperty({ enum: ['API', 'TREASURY'] })
  origin!: 'API' | 'TREASURY';

  @ApiProperty({ example: '10000' })
  sourceAmountMinor!: string;

  @ApiProperty({ example: 'EUR' })
  sourceCurrency!: string;

  @ApiProperty({ example: '10855' })
  programAmountMinor!: string;

  @ApiProperty({ example: 'USD' })
  programCurrency!: string;

  @ApiProperty({ example: '1.085500000000' })
  fxRate!: string;

  @ApiProperty({ format: 'date-time' })
  fxAsOf!: string;

  @ApiProperty({ format: 'date-time' })
  reservedAt!: string;

  @ApiProperty({ format: 'date-time', nullable: true })
  releasedAt!: string | null;

  @ApiProperty({ example: '999989145' })
  availableMinor!: string;
}

export class QuoteResponseDto {
  @ApiProperty({ example: true })
  indicative!: true;

  @ApiProperty({ format: 'uuid' })
  programId!: string;

  @ApiProperty({ example: 'USD' })
  programCurrency!: string;

  @ApiProperty({ example: '10000' })
  sourceAmountMinor!: string;

  @ApiProperty({ example: 'EUR' })
  sourceCurrency!: string;

  @ApiProperty({ example: '10855' })
  programAmountMinor!: string;

  @ApiProperty({ example: '1.085500000000' })
  fxRate!: string;

  @ApiProperty({ format: 'date-time' })
  fxAsOf!: string;

  @ApiProperty({ example: '1000000000' })
  availableMinor!: string;

  @ApiProperty()
  sufficient!: boolean;
}
