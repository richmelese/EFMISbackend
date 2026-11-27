import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength, ValidateNested
} from 'class-validator';
import { TABLE_EXPORT_FORMATS, type TableExportFormat } from '../../../../common/utils/table-export';
import { PACKAGE_STATUSES } from '../entities/demand-package.entity';
import { DemandPackageDto } from './demand-package.dto';

export const REVIEW_QUEUE_LEVELS = ['woreda', 'zone', 'region'] as const;
export const PACKAGE_DECISIONS = ['APPROVE', 'RETURN', 'PARTIAL_APPROVE', 'HOLD', 'RESUME', 'DISPUTE'] as const;
export type PackageDecision = (typeof PACKAGE_DECISIONS)[number];

export class PackageQueueQueryDto {
  @ApiProperty({ enum: REVIEW_QUEUE_LEVELS, example: 'woreda', description: 'woreda: kebele packages; zone: woreda packages; region: zone packages' })
  @IsIn(REVIEW_QUEUE_LEVELS)
  level: (typeof REVIEW_QUEUE_LEVELS)[number];

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Defaults to the current season' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({ enum: PACKAGE_STATUSES, example: 'SUBMITTED', description: 'SUBMITTED = waiting for review' })
  @IsOptional()
  @IsIn(PACKAGE_STATUSES)
  status?: string;
}

export class OpenPackagesQueryDto {
  @ApiProperty({ enum: ['woreda', 'zone'], example: 'woreda', description: 'woreda: woreda packages being put together; zone: zone packages' })
  @IsIn(['woreda', 'zone'])
  level: 'woreda' | 'zone';

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Defaults to the current season' })
  @IsOptional()
  @IsString()
  seasonId?: string;
}

export class PackageExportQueryDto {
  @ApiProperty({ enum: TABLE_EXPORT_FORMATS, example: 'xlsx' })
  @IsIn(TABLE_EXPORT_FORMATS)
  format: TableExportFormat;
}

export class PackageMetricsQueryDto {
  @ApiProperty({ enum: REVIEW_QUEUE_LEVELS, example: 'woreda' })
  @IsIn(REVIEW_QUEUE_LEVELS)
  level: (typeof REVIEW_QUEUE_LEVELS)[number];

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Defaults to the current season' })
  @IsOptional()
  @IsString()
  seasonId?: string;
}

export class PackageQueueItemDto {
  @ApiProperty({ example: 'PKG-MEHER-2026-KEB-01-R1' }) id: string;
  @ApiProperty({ example: 'KEBELE' }) unitType: string;
  @ApiProperty({ example: 'KEB-01' }) adminUnitId: string;
  @ApiProperty({ example: 'Wonji Gefersa' }) unitName: string;
  @ApiProperty({ example: 1 }) revision: number;
  @ApiProperty({ enum: PACKAGE_STATUSES, example: 'SUBMITTED' }) status: string;
  @ApiPropertyOptional({ nullable: true }) submittedAt: Date | null;
  @ApiProperty({ example: false }) autoSubmitted: boolean;
  @ApiPropertyOptional({ nullable: true }) decidedAt: Date | null;
  @ApiProperty({ example: 12, description: 'Farmer requests (kebele package) or kebele packages (woreda package)' }) memberCount: number;
  @ApiProperty({ example: 180.5 }) totalApprovedQtl: number;
  @ApiProperty({ example: 175, description: 'After adjustments' }) totalFinalQtl: number;
  @ApiPropertyOptional({ example: 'PKG-MEHER-2026-WOR-OR-ADAMA-R1', nullable: true, description: 'The reviewer’s package to decide on' })
  parentPackageId: string | null;
  @ApiPropertyOptional({ example: 26.5, nullable: true, description: 'Hours since submission while it waits (SUBMITTED, HELD, DISPUTED)' })
  pendingHours: number | null;
}

export class DecisionMemberDto {
  @ApiProperty({ example: 'PKG-MEHER-2026-KEB-01-R1', description: 'A member package waiting for review' })
  @IsString()
  @IsNotEmpty()
  packageId: string;

  @ApiProperty({ enum: ['APPROVE', 'RETURN'] })
  @IsIn(['APPROVE', 'RETURN'])
  decision: 'APPROVE' | 'RETURN';

  @ApiPropertyOptional({ example: 'Urea far above last season; check with the DAs', description: 'Note for a returned member (defaults to the decision comments)' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comments?: string;
}

export class PackageDecisionDto {
  @ApiProperty({
    enum: PACKAGE_DECISIONS,
    example: 'APPROVE',
    description: 'APPROVE / RETURN the waiting members (all, or memberIds); PARTIAL_APPROVE decides each waiting member (members); HOLD (woreda) pauses the package, or only memberIds; DISPUTE (zone) pauses the package; RESUME continues it, or only the held memberIds'
  })
  @IsIn(PACKAGE_DECISIONS)
  action: PackageDecision;

  @ApiPropertyOptional({ example: '1234', description: 'Electronic signature PIN (APPROVE, PARTIAL_APPROVE)' })
  @IsOptional()
  @IsString()
  pin?: string;

  @ApiPropertyOptional({ description: 'Account password, instead of the PIN' })
  @IsOptional()
  @IsString()
  password?: string;

  @ApiPropertyOptional({ example: 'Figures checked against last season', description: 'Required for RETURN, PARTIAL_APPROVE, HOLD and DISPUTE' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comments?: string;

  @ApiPropertyOptional({ type: [String], description: 'APPROVE / RETURN / HOLD only these waiting members, or RESUME only these held members (default: all of them)' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  memberIds?: string[];

  @ApiPropertyOptional({ type: [DecisionMemberDto], description: 'PARTIAL_APPROVE: a decision for every waiting member, at least one of each' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => DecisionMemberDto)
  members?: DecisionMemberDto[];
}

export class AdjustmentChangeDto {
  @ApiProperty({ example: 'UREA' })
  @IsString()
  @IsNotEmpty()
  fertilizerType: string;

  @ApiProperty({ example: 120.5, description: 'New quantity in quintals' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  newQtl: number;
}

export class CreatePackageAdjustmentDto {
  @ApiProperty({ example: 'PKG-MEHER-2026-KEB-01-R1', description: 'The member package (kebele package for a woreda, woreda package for a zone)' })
  @IsString()
  @IsNotEmpty()
  memberPackageId: string;

  @ApiPropertyOptional({ type: [AdjustmentChangeDto], description: 'One entry per fertilizer type changed; all are saved as one version' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AdjustmentChangeDto)
  changes?: AdjustmentChangeDto[];

  @ApiPropertyOptional({ example: 'UREA', description: 'Shortcut for a single change (use `changes` for several)' })
  @IsOptional()
  @IsString()
  fertilizerType?: string;

  @ApiPropertyOptional({ example: 120.5, description: 'Shortcut for a single change: new quantity in quintals' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  newQtl?: number;

  @ApiProperty({ example: 'Flooding destroyed part of the lowland plots', description: 'Why the quantities change (mandatory, one reason for the whole adjustment)' })
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  justification: string;
}

export class CreatePackageCommentDto {
  @ApiProperty({ example: 'Please check @Adama Woreda Agronomist figures for Urea' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  text: string;

  @ApiPropertyOptional({ example: 12, description: 'Reply to this comment' })
  @IsOptional()
  @IsInt()
  parentId?: number;
}

export class PackageAdjustmentDto {
  @ApiProperty({ example: '7' }) id: string;
  @ApiProperty({ example: 'PKG-MEHER-2026-WOR-OR-ADAMA-R1', description: 'Package under review' }) packageId: string;
  @ApiProperty({ example: 'PKG-MEHER-2026-KEB-01-R1', description: 'Member whose line changed' }) memberPackageId: string;
  @ApiProperty({ example: 'Wonji Gefersa' }) memberUnitName: string;
  @ApiProperty({ example: 'UREA' }) fertilizerType: string;
  @ApiProperty({ example: 130 }) fromQtl: number;
  @ApiProperty({ example: 117 }) toQtl: number;
  @ApiPropertyOptional({ example: -10, nullable: true, description: 'null when the line was 0 before' }) changePct: number | null;
  @ApiProperty({ example: 'Flooding destroyed part of the lowland plots' }) justification: string;
  @ApiProperty({ example: 'WOREDA' }) level: string;
  @ApiProperty({ example: 2, description: 'Version of the member after this change' }) version: number;
  @ApiProperty({ example: 'Adama Woreda Agronomist' }) authorName: string;
  @ApiProperty() createdAt: Date;
}

export class PackageVersionDto {
  @ApiProperty({ example: 'PKG-MEHER-2026-KEB-01-R1' }) packageId: string;
  @ApiProperty({ example: 1 }) version: number;
  @ApiProperty({ example: 'ADJUSTMENT' }) reason: string;
  @ApiPropertyOptional({ example: '7', nullable: true }) adjustmentId: string | null;
  @ApiProperty({ example: { UREA: 130, NPS_B: 100 } }) linesBefore: Record<string, number>;
  @ApiProperty({ example: { UREA: 117, NPS_B: 100 } }) linesAfter: Record<string, number>;
  @ApiProperty({ example: 'Adama Woreda Agronomist' }) createdByName: string;
  @ApiProperty() createdAt: Date;
}

export class PackageCommentDto {
  @ApiProperty({ example: 12 }) id: number;
  @ApiProperty({ example: 'Adama Woreda Agronomist' }) author: string;
  @ApiProperty({ example: 'Please check the Urea figures' }) text: string;
  @ApiProperty({ example: '09:30' }) time: string;
  @ApiProperty({ example: '2026-11-04 09:30:00' }) createdAt: string;
  @ApiPropertyOptional({ nullable: true }) parentId: number | null;
  @ApiProperty({ type: [String], example: ['Wonji Gefersa Kebele Officer'] }) mentions: string[];
}

export class PackageDetailDto extends DemandPackageDto {
  @ApiPropertyOptional({ enum: ['WOREDA', 'ZONE'], nullable: true, description: 'Woreda / zone package: the level reviewing its members' })
  reviewLevel: string | null;
  @ApiProperty({ type: [String], example: ['APPROVE', 'RETURN', 'PARTIAL_APPROVE', 'HOLD', 'ADJUST'], description: 'What you can do on this package now' })
  availableActions: string[];
  @ApiProperty({ type: [PackageAdjustmentDto], description: 'Adjustments made in this package’s review, and adjustments of this package as a member' })
  adjustments: PackageAdjustmentDto[];
  @ApiProperty({ type: [PackageVersionDto], description: 'This package’s lines before and after each change' })
  versions: PackageVersionDto[];
  @ApiProperty({ type: [PackageCommentDto] }) comments: PackageCommentDto[];
}

export class PackageDecisionResultDto {
  @ApiProperty({ example: true, description: 'Always false now: approving members stores them in the package; submit sends it on (kept for compatibility)' }) forwarded: boolean;
  @ApiProperty({ type: PackageDetailDto }) package: PackageDetailDto;
}

export class UnitApprovalTimeDto {
  @ApiProperty({ example: 'KEB-01' }) unitId: string;
  @ApiProperty({ example: 'Wonji Gefersa' }) unitName: string;
  @ApiProperty({ example: 2 }) submitted: number;
  @ApiProperty({ example: 1 }) approved: number;
  @ApiPropertyOptional({ example: 20.5, nullable: true }) avgApprovalHours: number | null;
}

export class PackageMetricsDto {
  @ApiProperty({ example: 'woreda' }) level: string;
  @ApiProperty({ example: 'MEHER-2026' }) seasonId: string;
  @ApiProperty({ example: 3, description: 'Packages waiting for review (SUBMITTED)' }) pendingCount: number;
  @ApiProperty({ example: { SUBMITTED: 3, APPROVED: 10, RETURNED: 1, HELD: 0, DISPUTED: 0 } }) statusCounts: Record<string, number>;
  @ApiPropertyOptional({ example: 30.2, nullable: true, description: 'Submission to approval, hours' }) avgApprovalHours: number | null;
  @ApiProperty({ type: [UnitApprovalTimeDto], description: 'Per kebele (woreda level) or woreda (zone level)' }) byUnit: UnitApprovalTimeDto[];
  @ApiProperty({ example: 4 }) adjustmentCount: number;
  @ApiProperty({ example: 1, description: 'Adjustments of more than 10 % (or from 0)' }) largeAdjustmentCount: number;
  @ApiProperty({ type: [PackageAdjustmentDto], description: 'The latest large adjustments (at most 20)' }) largeAdjustments: PackageAdjustmentDto[];
}
