import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class CloneDemandSubmissionDto {
  @ApiProperty({ example: 'FARM-2026-04821', description: 'Farmer ID to clone demand for' })
  @IsString()
  farmerId: string;

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Target season ID (defaults to active season)' })
  @IsOptional()
  @IsString()
  targetSeasonId?: string;
}

