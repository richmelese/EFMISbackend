import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
  ValidateNested
} from 'class-validator';

export class ReviewDemandLineDto {
  @ApiProperty({ example: 'NPS_B', enum: ['UREA', 'DAP', 'NPS_B', 'NPK_ZN', 'NPSB', 'NPS'] })
  @IsString()
  @IsIn(['UREA', 'DAP', 'NPS_B', 'NPK_ZN', 'NPSB', 'NPS'])
  fertilizerType: string;

  @ApiPropertyOptional({ example: 10.5, description: 'Approved quantity in quintals' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  approvedQtl?: number;

  @ApiPropertyOptional({ example: 'Adjusted to agro-ecological ceiling', description: 'Review note for this specific line' })
  @IsOptional()
  @IsString()
  comments?: string;
}

export class ReviewDemandSubmissionDto {
  @ApiProperty({
    example: 'APPROVE',
    enum: ['APPROVE', 'REQUEST_REVISION', 'REJECT'],
    description: 'Decision action for this seasonal demand submission'
  })
  @IsEnum(['APPROVE', 'REQUEST_REVISION', 'REJECT'])
  action: 'APPROVE' | 'REQUEST_REVISION' | 'REJECT';

  @ApiPropertyOptional({
    example: '1234',
    description: 'Officer electronic signature PIN (required for approval)'
  })
  @IsOptional()
  @IsString()
  pin?: string;

  @ApiPropertyOptional({
    example: 'Approved with minor adjustment to Urea',
    description: 'Review comments or justification (mandatory when rejecting or requesting revisions)'
  })
  @ValidateIf((o: ReviewDemandSubmissionDto) => o.action === 'REQUEST_REVISION' || o.action === 'REJECT')
  @IsNotEmpty({ message: 'Justification comments are required when requesting revisions or rejecting a demand' })
  @IsString()
  comments?: string;

  @ApiPropertyOptional({
    type: [ReviewDemandLineDto],
    description: 'Per-fertilizer line approved quantities and comments'
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReviewDemandLineDto)
  lines?: ReviewDemandLineDto[];
}

