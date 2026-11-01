import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsOptional, IsString } from 'class-validator';

export class BulkReviewDemandDto {
  @ApiProperty({
    description: 'Array of submission IDs to review in batch (max 100 per REQ-1.1-007)',
    type: [String],
    example: ['SUB-2026-00001', 'SUB-2026-00002']
  })
  @IsArray()
  @ArrayMinSize(1, { message: 'At least one submission ID must be provided' })
  @ArrayMaxSize(100, { message: 'Bulk review is capped at a maximum of 100 submissions per batch' })
  @IsString({ each: true })
  submissionIds: string[];

  @ApiProperty({
    description: 'Review action to apply to all selected submissions',
    enum: ['APPROVE', 'REQUEST_REVISION', 'REJECT'],
    example: 'APPROVE'
  })
  @IsEnum(['APPROVE', 'REQUEST_REVISION', 'REJECT'])
  action: 'APPROVE' | 'REQUEST_REVISION' | 'REJECT';

  @ApiPropertyOptional({
    description: 'Electronic signature PIN of the reviewing officer (mandatory for APPROVE)',
    example: '1234'
  })
  @IsOptional()
  @IsString()
  pin?: string;

  @ApiPropertyOptional({
    description: 'Common justification or comments applied to the batch (mandatory for REJECT and REQUEST_REVISION)',
    example: 'Approved following Kebele committee verification'
  })
  @IsOptional()
  @IsString()
  commonComments?: string;

  @ApiProperty({
    description: 'Target agricultural season ID',
    example: 'SEASON-2026-MEHER'
  })
  @IsString()
  targetSeasonId: string;

  @ApiProperty({
    description: 'Target Kebele administrative unit ID',
    example: 'AU-AMH-W01-K01'
  })
  @IsString()
  targetAdminUnitId: string;
}

export class BulkReviewItemResultDto {
  @ApiProperty({ example: 'SUB-2026-00001' })
  submissionId: string;

  @ApiProperty({ example: 'KEBELE_APPROVED' })
  status: string;

  @ApiProperty({ example: true })
  success: boolean;

  @ApiPropertyOptional({ example: 'Line exceeding ceiling' })
  error?: string;
}

export class BulkReviewResponseDto {
  @ApiProperty({ example: 'BATCH-REV-abc1234' })
  batchId: string;

  @ApiProperty({ example: 'APPROVE' })
  action: string;

  @ApiProperty({ example: 2 })
  totalCount: number;

  @ApiProperty({ example: 2 })
  successfulCount: number;

  @ApiProperty({ example: 0 })
  failedCount: number;

  @ApiPropertyOptional({ example: 'SIG-xyz9876' })
  signatureId?: string;

  @ApiProperty({ type: [BulkReviewItemResultDto] })
  results: BulkReviewItemResultDto[];
}

