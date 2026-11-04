import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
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

  @ApiPropertyOptional({
    enum: ['APPROVE', 'REVISION'],
    description: 'PARTIAL_APPROVE only: approve this line, or return it to the DA for revision'
  })
  @IsOptional()
  @IsIn(['APPROVE', 'REVISION'])
  decision?: 'APPROVE' | 'REVISION';

  @ApiPropertyOptional({ example: 'Adjusted to agro-ecological ceiling', description: 'Review note for this specific line' })
  @IsOptional()
  @IsString()
  comments?: string;
}

export class ReviewDemandSubmissionDto {
  @ApiProperty({
    example: 'APPROVE',
    enum: ['APPROVE', 'PARTIAL_APPROVE', 'REQUEST_REVISION', 'REJECT'],
    description:
      'Decision for this seasonal demand submission. PARTIAL_APPROVE approves the lines marked APPROVE and returns the others (lines[].decision)'
  })
  @IsEnum(['APPROVE', 'PARTIAL_APPROVE', 'REQUEST_REVISION', 'REJECT'])
  action: 'APPROVE' | 'PARTIAL_APPROVE' | 'REQUEST_REVISION' | 'REJECT';

  @ApiPropertyOptional({
    example: '1234',
    description: 'Officer electronic signature PIN (required for approval and partial approval)'
  })
  @IsOptional()
  @IsString()
  pin?: string;

  @ApiPropertyOptional({
    example: 'Approved with minor adjustment to Urea',
    description: 'Review comments or justification (mandatory when rejecting or requesting revisions)'
  })
  @ValidateIf((o: ReviewDemandSubmissionDto) => o.action === 'REQUEST_REVISION' || o.action === 'REJECT' || o.action === 'PARTIAL_APPROVE')
  @IsNotEmpty({ message: 'Justification comments are required when requesting revisions, partially approving or rejecting a demand' })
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

  @ApiProperty({ example: 45 })
  totalProcessed: number;

  @ApiProperty({ example: 45 })
  successCount: number;

  @ApiProperty({ example: 0 })
  failureCount: number;

  @ApiProperty({ example: 382.5 })
  totalApprovedQtl: number;

  @ApiPropertyOptional({ example: 'SIG-2026-0042' })
  signatureId?: string;

  @ApiProperty({ type: [BulkReviewItemResultDto] })
  results: BulkReviewItemResultDto[];
}

export class KebeleDemandMetricsQueryDto {
  @ApiPropertyOptional({
    description: 'Kebele admin unit ID (defaults to user scoped unit)',
    example: 'AU-AMH-W01-K01'
  })
  @IsOptional()
  @IsString()
  adminUnitId?: string;

  @ApiPropertyOptional({
    description: 'Season ID or code (defaults to current active season)',
    example: 'SEASON-2026-MEHER'
  })
  @IsOptional()
  @IsString()
  seasonId?: string;
}

export class KebeleDemandMetricsDto {
  @ApiProperty({ example: 'AU-AMH-W01-K01' })
  adminUnitId: string;

  @ApiProperty({ example: 'Kebele 01' })
  adminUnitName: string;

  @ApiProperty({ example: 'SEASON-2026-MEHER' })
  seasonId: string;

  @ApiProperty({ example: '2026-MEHER' })
  seasonCode: string;

  @ApiProperty({ description: 'Number of submissions awaiting Kebele officer review', example: 14 })
  pendingCount: number;

  @ApiProperty({ description: 'Number of submissions approved by Kebele officer', example: 45 })
  approvedCount: number;

  @ApiProperty({ description: 'Number of submissions returned for revision', example: 3 })
  revisionCount: number;

  @ApiProperty({ example: 1, description: 'Partially approved (some lines returned to the DA)' })
  partialCount: number;

  @ApiProperty({ description: 'Number of submissions rejected', example: 1 })
  rejectedCount: number;

  @ApiProperty({ description: 'Total submissions in this season for this Kebele', example: 63 })
  totalSubmissions: number;

  @ApiProperty({ description: 'Approval percentage (0-100)', example: 71.4 })
  approvalRatePct: number;

  @ApiProperty({ description: 'Average hours elapsed from submission to review decision', example: 18.5 })
  avgTimeToApprovalHours: number;

  @ApiProperty({ description: 'Number of submissions with flagged anomalies', example: 4 })
  anomalyCount: number;

  @ApiProperty({ description: 'Total requested fertilizer quantity in quintals', example: 1420.5 })
  totalRequestedQtl: number;

  @ApiProperty({ description: 'Total approved fertilizer quantity in quintals', example: 1280.0 })
  totalApprovedQtl: number;
}

export class ReopenDemandDto {
  @ApiProperty({
    type: [String],
    example: ['SUB-MEHER-2026-FARM-2026-04821'],
    description: 'Kebele-approved requests not yet submitted to the woreda'
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  submissionIds: string[];

  @ApiProperty({ example: 'Woreda returned the package: Urea above the recommended rate', minLength: 5 })
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  comments: string;
}

export class ReopenDemandResultDto {
  @ApiProperty({ type: [String], description: 'The requests now pending kebele review again' })
  reopened: string[];
}
