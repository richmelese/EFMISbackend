import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { PACKAGE_STATUSES, PACKAGE_UNIT_TYPES } from '../entities/demand-package.entity';

export class CurrentKebelePackageQueryDto {
  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Season (defaults to the current season)' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({ example: 'KEB-01', description: "Kebele (defaults to the officer's own kebele)" })
  @IsOptional()
  @IsString()
  unitId?: string;
}

export class SubmitPackageDto {
  @ApiProperty({ example: '1234', description: 'Electronic signature PIN of the kebele officer' })
  @IsString()
  @IsNotEmpty()
  pin: string;
}

export class DemandPackageLineDto {
  @ApiProperty({ example: 'UREA' }) fertilizerType: string;
  @ApiProperty({ example: 45.5, description: 'Sum of the members’ approved quintals' }) approvedQtl: number;
  @ApiPropertyOptional({ example: null, nullable: true, description: 'Set by an area review adjustment' }) adjustedQtl: number | null;
  @ApiProperty({ example: 45.5, description: 'Quantity carried forward (adjusted, or approved when not adjusted)' }) finalQtl: number;
}

export class DemandPackageMemberDto {
  @ApiProperty({ example: 'SUB-MEHER-2026-04821' }) submissionId: string;
  @ApiProperty({ example: 'FARM-2026-04821' }) farmerId: string;
  @ApiProperty({ example: 'Girma Wolde Aragaw' }) farmerName: string;
  @ApiProperty({ example: 16.5 }) approvedQtl: number;
  @ApiProperty({ example: { NPS_B: 7.5, UREA: 9 }, description: 'Approved quintals per fertilizer type' })
  lines: Record<string, number>;
}

export class DemandPackageSummaryDto {
  @ApiProperty({ example: 'PKG-MEHER-2026-KEB-01-R1' }) id: string;
  @ApiProperty({ example: 1 }) revision: number;
  @ApiProperty({ enum: PACKAGE_STATUSES, example: 'SUBMITTED' }) status: string;
  @ApiProperty({ example: 12 }) memberCount: number;
  @ApiProperty({ example: 180.5 }) totalApprovedQtl: number;
  @ApiPropertyOptional({ example: '2026-03-30T08:00:00.000Z', nullable: true }) submittedAt: Date | null;
  @ApiProperty({ example: false, description: 'Submitted by the system at the collection deadline' }) autoSubmitted: boolean;
}

export class DemandPackageDto extends DemandPackageSummaryDto {
  @ApiProperty({ enum: PACKAGE_UNIT_TYPES, example: 'KEBELE' }) unitType: string;
  @ApiProperty({ example: 'KEB-01' }) adminUnitId: string;
  @ApiProperty({ example: 'Wonji Gefersa' }) unitName: string;
  @ApiProperty({ example: 'MEHER-2026' }) seasonId: string;
  @ApiProperty({ example: 'Meher 2026' }) seasonName: string;
  @ApiProperty({ example: '2026-03-31', format: 'date', description: 'Open packages are submitted automatically after this day' })
  collectionDeadline: string;
  @ApiPropertyOptional({ example: 'USR-KEB-01', nullable: true }) submittedBy: string | null;
  @ApiPropertyOptional({ example: 'SIG-…', nullable: true }) signatureId: string | null;
  @ApiPropertyOptional({ example: 'WFC-…', nullable: true, description: 'DEMAND_PACKAGE_REVIEW case at the woreda' })
  workflowCaseId: string | null;
  @ApiProperty({ type: [DemandPackageLineDto] }) lines: DemandPackageLineDto[];
  @ApiProperty({
    type: [DemandPackageMemberDto],
    description: 'Open package: the approved requests it would submit now. Submitted package: the snapshot taken at submission'
  })
  members: DemandPackageMemberDto[];
  @ApiProperty({ type: [DemandPackageSummaryDto], description: 'Every revision of this unit’s package for the season' })
  revisions: DemandPackageSummaryDto[];
}

export class AutoSubmitSummaryDto {
  @ApiProperty({ example: 3 }) submitted: number;
  @ApiProperty({ example: ['PKG-MEHER-2026-KEB-01-R1'] }) packageIds: string[];
}
