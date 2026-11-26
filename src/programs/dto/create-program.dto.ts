import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';
import { IsKnownCurrency, IsMinorAmount } from '../../common/money/constraints';

export class CreateProgramDto {
  @ApiProperty({ example: 'EU Supply Chain 2026' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiProperty({ example: 'USD' })
  @IsString()
  @IsKnownCurrency()
  currency!: string;

  @ApiProperty({ example: '1000000000' })
  @IsString()
  @IsMinorAmount()
  creditLimitMinor!: string;
}
