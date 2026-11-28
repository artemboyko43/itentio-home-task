import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { ProgramResponseDto } from './program.response';

export class ListProgramsQueryDto {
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

export class ProgramPageDto {
  @ApiProperty({ type: [ProgramResponseDto] })
  data!: ProgramResponseDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}
