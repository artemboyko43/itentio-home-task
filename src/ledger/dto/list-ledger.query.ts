import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ListLedgerQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cursor?: string;
}

export class LedgerEntryResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  programId!: string;

  @ApiProperty({ format: 'uuid', nullable: true })
  reservationId!: string | null;

  @ApiProperty({ enum: ['RESERVE', 'RELEASE', 'ADJUST', 'LIMIT_SET'] })
  type!: 'RESERVE' | 'RELEASE' | 'ADJUST' | 'LIMIT_SET';

  @ApiProperty({ example: '-10855' })
  reservedDeltaMinor!: string;

  @ApiProperty({ example: '0' })
  reservedAfterMinor!: string;

  @ApiProperty({ example: '1000000000' })
  limitAfterMinor!: string;

  @ApiProperty({ example: 'dev-user' })
  actorSubject!: string;

  @ApiProperty()
  correlationId!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metadata!: Record<string, unknown>;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class LedgerPageDto {
  @ApiProperty({ type: [LedgerEntryResponseDto] })
  data!: LedgerEntryResponseDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}
