import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { PageQueryDto } from '../../../common/dto/pagination.dto';

export class ListDemandSubmissionsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Filter by season ID (defaults to active season)' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({ example: 'SUBMITTED', description: 'Filter by submission status' })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ example: 'FARM-2026-04821', description: 'Filter by farmer ID' })
  @IsOptional()
  @IsString()
  farmerId?: string;

  @ApiPropertyOptional({ example: 'KEB-01', description: 'Filter by administrative unit ID' })
  @IsOptional()
  @IsString()
  adminUnitId?: string;
}

export class DemandLineResponseDto {
  @ApiProperty({ example: 'LINE-2026-00001-UREA' })
  id: string;

  @ApiProperty({ example: 'SUB-2026-00001' })
  submissionId: string;

  @ApiProperty({ example: 'UREA' })
  fertilizerType: string;

  @ApiProperty({ example: 4.5 })
  requestedQtl: number;

  @ApiProperty({ example: 4.0 })
  recommendedQtl: number;

  @ApiPropertyOptional({ example: 4.0, nullable: true })
  approvedQtl: number | null;

  @ApiPropertyOptional({ enum: ['APPROVED', 'REVISION_REQUESTED'], nullable: true, description: 'Kebele decision on this line (partial approval)' })
  status: 'APPROVED' | 'REVISION_REQUESTED' | null;

  @ApiPropertyOptional({ nullable: true, example: 'Urea above the soil recommendation; check the area' })
  reviewComment: string | null;

  @ApiProperty({ example: [] })
  qualityFlags: any[];

  @ApiProperty({ example: '2026-08-18T09:00:00.000Z' })
  createdAt: string;

  @ApiProperty({ example: '2026-08-18T09:00:00.000Z' })
  updatedAt: string;
}

export class FarmerSummaryDto {
  @ApiProperty({ example: 'FARM-2026-04821' })
  id: string;

  @ApiProperty({ example: 'Abebe Bikila' })
  name: string;

  @ApiProperty({ example: '0911223344' })
  phone: string;

  @ApiPropertyOptional({ example: 'Male', nullable: true })
  gender?: string | null;

  @ApiProperty({ example: 'Wonji Gefersa' })
  kebele: string;

  @ApiProperty({ example: 'KEB-01' })
  kebeleId: string;

  @ApiProperty({ example: 'KEB-01' })
  adminUnitId: string;
}

export class DemandSubmissionResponseDto {
  @ApiProperty({ example: 'SUB-2026-04821' })
  id: string;

  @ApiProperty({ example: 'FARM-2026-04821' })
  farmerId: string;

  @ApiProperty({ example: 'MEHER-2026' })
  seasonId: string;

  @ApiPropertyOptional({ example: 'Meher 2026' })
  seasonName?: string;

  @ApiProperty({ example: 'KEB-01' })
  adminUnitId: string;

  @ApiProperty({ example: 'SUBMITTED' })
  status: string;

  @ApiProperty({ example: [] })
  qualityFlags: any[];

  @ApiPropertyOptional({ example: 'Early demand capture for main rainfed crop' })
  notes: string | null;

  @ApiProperty({ example: 10.0 })
  totalRequestedQtl: number;

  @ApiProperty({ example: 8.5 })
  totalRecommendedQtl: number;

  @ApiPropertyOptional({ example: 8.5, nullable: true })
  totalApprovedQtl: number | null;

  @ApiPropertyOptional({ example: '2026-08-18T09:00:00.000Z', nullable: true })
  submittedAt: string | null;

  @ApiPropertyOptional({ example: 'USR-DA-01', nullable: true })
  submittedBy: string | null;

  @ApiProperty({ example: '2026-08-18T09:00:00.000Z' })
  createdAt: string;

  @ApiProperty({ example: '2026-08-18T09:00:00.000Z' })
  updatedAt: string;

  @ApiProperty({ type: () => [DemandLineResponseDto] })
  lines: DemandLineResponseDto[];

  @ApiPropertyOptional({ type: () => FarmerSummaryDto })
  farmer?: FarmerSummaryDto;

  @ApiPropertyOptional({ example: 2.5, description: 'Total farm holdings in hectares' })
  farmSizeHa?: number;
}

