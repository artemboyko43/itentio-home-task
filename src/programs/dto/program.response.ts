import { ApiProperty } from '@nestjs/swagger';

export class ProgramResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'EU Supply Chain 2026' })
  name!: string;

  @ApiProperty({ example: 'USD' })
  currency!: string;

  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] })
  status!: 'ACTIVE' | 'SUSPENDED';

  @ApiProperty({ example: '1000000000' })
  creditLimitMinor!: string;

  @ApiProperty({ example: '0' })
  reservedMinor!: string;

  @ApiProperty({ example: '1000000000' })
  availableMinor!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class AvailabilityResponseDto {
  @ApiProperty({ format: 'uuid' })
  programId!: string;

  @ApiProperty({ example: 'USD' })
  currency!: string;

  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] })
  status!: 'ACTIVE' | 'SUSPENDED';

  @ApiProperty({ example: '1000000000' })
  creditLimitMinor!: string;

  @ApiProperty({ example: '0' })
  reservedMinor!: string;

  @ApiProperty({ example: '1000000000' })
  availableMinor!: string;

  @ApiProperty({ format: 'date-time' })
  asOf!: string;
}
