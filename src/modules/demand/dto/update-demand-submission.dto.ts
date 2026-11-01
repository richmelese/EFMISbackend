import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsOptional, IsString, ValidateNested } from 'class-validator';
import { DEMAND_SUBMISSION_STATUSES } from '../entities/demand-submission.entity';
import { CreateDemandLineDto } from './create-demand-submission.dto';

export class UpdateDemandSubmissionDto {
  @ApiPropertyOptional({ type: () => [CreateDemandLineDto], description: 'Updated demand lines' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateDemandLineDto)
  lines?: CreateDemandLineDto[];

  @ApiPropertyOptional({ example: 'Updated note' })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ enum: DEMAND_SUBMISSION_STATUSES })
  @IsOptional()
  @IsIn(DEMAND_SUBMISSION_STATUSES)
  status?: string;
}

