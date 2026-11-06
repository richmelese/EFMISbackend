import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { SignatureDto } from '../../../common/dto/signature.dto';

export class SubmitRegionDto extends SignatureDto {
  @ApiPropertyOptional({ example: 'Final Meher demand' })
  @IsOptional()
  @IsString()
  finalComments?: string;
}

export class PrepareSubmissionDto {
  @ApiPropertyOptional({ example: 'MEHER-2026' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({ example: 'Draft notes from regional expert' })
  @IsOptional()
  @IsString()
  comments?: string;
}

export class SendForApprovalDto {
  @ApiPropertyOptional({ example: 'Ready for Bureau Head signoff' })
  @IsOptional()
  @IsString()
  comments?: string;
}

export class ReturnSubmissionDto {
  @ApiProperty({ example: 'Needs adjustment on East Shewa figures' })
  @IsNotEmpty()
  @IsString()
  comments: string;
}

export class WithdrawSubmissionDto {
  @ApiProperty({ example: 'Identified late discrepancy in woreda allocations' })
  @IsNotEmpty()
  @IsString()
  reason: string;
}

export class ManualFallbackDto {
  @ApiProperty({ example: 'OFFICIAL_COURIER' })
  @IsNotEmpty()
  @IsString()
  channel: string;

  @ApiProperty({ example: 'Signed hard copy sent via official diplomatic courier dispatch #4812' })
  @IsNotEmpty()
  @IsString()
  note: string;
}

export class UploadSubmissionDocumentDto {
  @ApiProperty({ example: 'SOIL_ANALYSIS' })
  @IsNotEmpty()
  @IsString()
  documentType: string;
}

export class SoilOverlayQueryDto {
  @ApiPropertyOptional({ example: 'MEHER-2026' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({ example: 'P_DEFICIENCY' })
  @IsOptional()
  @IsString()
  layer?: string;

  @ApiPropertyOptional({ example: 'zone', enum: ['zone', 'woreda'] })
  @IsOptional()
  @IsIn(['zone', 'woreda'])
  level?: 'zone' | 'woreda';
}

export class TrendsQueryDto {
  @ApiPropertyOptional({ example: 'UREA' })
  @IsOptional()
  @IsString()
  fertilizerType?: string;

  @ApiPropertyOptional({ example: 'UREA', description: 'Alias for fertilizerType' })
  @IsOptional()
  @IsString()
  type?: string;
}

export class EvaluateAlertsDto {
  @ApiPropertyOptional({ example: 'MEHER-2026' })
  @IsOptional()
  @IsString()
  seasonId?: string;
}

export class RegionalAnalysisExportQueryDto {
  @ApiProperty({ enum: ['xlsx', 'csv', 'pdf'], example: 'pdf' })
  @IsIn(['xlsx', 'csv', 'pdf'])
  format: 'xlsx' | 'csv' | 'pdf';

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Defaults to the current season' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({ example: 'zone', enum: ['zone', 'woreda'] })
  @IsOptional()
  @IsIn(['zone', 'woreda'])
  level?: 'zone' | 'woreda';
}

export class RegionalSubmissionExportQueryDto {
  @ApiProperty({ enum: ['xlsx', 'csv', 'pdf'], example: 'pdf' })
  @IsIn(['xlsx', 'csv', 'pdf'])
  format: 'xlsx' | 'csv' | 'pdf';
}
