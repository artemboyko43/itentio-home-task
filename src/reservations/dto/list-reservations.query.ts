import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { ReservationResponseDto } from './reservation.response';

export class ListReservationsQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'RELEASED'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'RELEASED'])
  status?: 'ACTIVE' | 'RELEASED';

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

export class ReleaseReservationDto {}

export class ReservationPageDto {
  @ApiProperty({ type: [ReservationResponseDto] })
  data!: ReservationResponseDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}
