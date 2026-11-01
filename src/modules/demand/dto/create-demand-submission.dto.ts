import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested
} from 'class-validator';
import { DEMAND_SUBMISSION_STATUSES } from '../entities/demand-submission.entity';
import { FERTILIZER_TYPES } from '../entities/demand-line.entity';

export class CreateDemandLineDto {
  @ApiProperty({ enum: FERTILIZER_TYPES, example: 'UREA' })
  @IsString()
  @IsIn(FERTILIZER_TYPES)
  fertilizerType: string;

  @ApiProperty({ example: 4.5, description: 'Requested quantity in quintals' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  requestedQtl: number;

  @ApiPropertyOptional({ example: 4.0, description: 'Recommended quantity in quintals' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  recommendedQtl?: number;

  @ApiPropertyOptional({ description: 'Structured quality flags' })
  @IsOptional()
  @IsArray()
  qualityFlags?: any[];
}

export class CreateDemandSubmissionDto {
  @ApiProperty({ example: 'FARM-2026-04821', description: 'Farmer ID' })
  @IsString()
  farmerId: string;

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Season ID or name (defaults to active season)' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiProperty({ type: () => [CreateDemandLineDto], description: 'Seasonal demand lines per fertilizer type' })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateDemandLineDto)
  lines: CreateDemandLineDto[];

  @ApiPropertyOptional({ example: 'Need additional urea for maize plot' })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ enum: DEMAND_SUBMISSION_STATUSES, default: 'DRAFT', required: false })
  @IsOptional()
  @IsIn(DEMAND_SUBMISSION_STATUSES)
  status?: string;
}
