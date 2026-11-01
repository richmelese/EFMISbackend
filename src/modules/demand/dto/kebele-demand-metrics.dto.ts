import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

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

  @ApiProperty({ description: 'Total approved fertilizer quantity in quintals', example: 1250.0 })
  totalApprovedQtl: number;
}

