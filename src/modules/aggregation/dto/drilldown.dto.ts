import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString } from 'class-validator';
import { TABLE_EXPORT_FORMATS, type TableExportFormat } from '../../../common/utils/table-export';
import { TOTAL_STAGES } from '../entities/demand-total.entity';

export const DRILL_LEVELS = ['NATIONAL', 'REGION', 'ZONE', 'WOREDA', 'KEBELE'] as const;
export const FARMER_PAGE_SIZES = [50, 100, 200] as const;

export class DrilldownQueryDto {
  @ApiPropertyOptional({ enum: DRILL_LEVELS, example: 'WOREDA', description: 'NATIONAL, or the level of `id` (the unit decides)' })
  @IsOptional()
  @IsIn(DRILL_LEVELS)
  level?: string;

  @ApiPropertyOptional({ example: 'WOR-OR-ADAMA', description: 'The unit (required below NATIONAL)' })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Defaults to the current season' })
  @IsOptional()
  @IsString()
  seasonId?: string;

  @ApiPropertyOptional({
    enum: [...TOTAL_STAGES, 'OWN'], example: 'KEBELE_APPROVED',
    description: 'Which approval the figures count (default KEBELE_APPROVED). OWN: the approval of the unit’s own level (kebele: KEBELE_APPROVED, woreda: WOREDA_APPROVED, zone: ZONE_APPROVED, region and country: REGION_APPROVED)'
  })
  @IsOptional()
  @IsIn([...TOTAL_STAGES, 'OWN'])
  stage?: string;

  @ApiPropertyOptional({ example: 'UREA', description: 'Show one fertilizer type (children quantities and farmers)' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ example: 1, description: 'Farmer level: page (from 1)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  page?: number;

  @ApiPropertyOptional({ enum: FARMER_PAGE_SIZES, example: 50, description: 'Farmer level: rows per page' })
  @IsOptional()
  @Type(() => Number)
  @IsIn(FARMER_PAGE_SIZES)
  pageSize?: number;
}

export class DrilldownExportQueryDto extends DrilldownQueryDto {
  @ApiProperty({ enum: TABLE_EXPORT_FORMATS, example: 'xlsx' })
  @IsIn(TABLE_EXPORT_FORMATS)
  format: TableExportFormat;
}

export class DemandReconciliationQueryDto {
  @ApiPropertyOptional({ example: 'WOR-OR-ADAMA', description: 'Defaults to your own unit (national roles: the country)' })
  @IsOptional()
  @IsString()
  unitId?: string;

  @ApiPropertyOptional({ example: 'MEHER-2026', description: 'Defaults to the current season' })
  @IsOptional()
  @IsString()
  seasonId?: string;
}

export class BreadcrumbItemDto {
  @ApiProperty({ example: 'WOREDA', description: 'NATIONAL for the country, otherwise the unit type' }) level: string;
  @ApiProperty({ example: 'WOR-OR-ADAMA' }) id: string;
  @ApiProperty({ example: 'Adama Woreda' }) name: string;
}

export class TypeTotalDto {
  @ApiProperty({ example: 'UREA' }) fertilizerType: string;
  @ApiProperty({ example: 1250.5 }) quintals: number;
  @ApiProperty({ example: 125.05, description: 'Metric tonnes (1 MT = 10 qtl)' }) mt: number;
  @ApiProperty({ example: 230 }) farmers: number;
}

export class StageTotalDto {
  @ApiProperty({ example: 2100 }) quintals: number;
  @ApiProperty({ example: 210 }) mt: number;
  @ApiProperty({ example: 400 }) farmers: number;
}

export const CARD_STATES = ['APPROVED', 'PARTIAL', 'RETURNED', 'WAITING', 'NOT_SUBMITTED'] as const;

export class StageCardDto {
  @ApiProperty({ enum: [...TOTAL_STAGES, 'MOA_APPROVED'], example: 'WOREDA_APPROVED', description: 'MOA_APPROVED: the Ministry signing the national demand document (next card of a region or the country)' }) stage: string;
  @ApiProperty({ example: 'OWN', description: 'OWN: the approval of the unit’s own level; NEXT: what the level above made of it' }) role: 'OWN' | 'NEXT';
  @ApiProperty({ example: 2100, description: 'Quintals at this stage (all types, or the `type` asked for)' }) quintals: number;
  @ApiProperty({ example: 210 }) mt: number;
  @ApiProperty({ example: 400 }) farmers: number;
  @ApiProperty({ enum: CARD_STATES, example: 'APPROVED', description: 'NOT_SUBMITTED: nothing sent up yet; WAITING: sent, no decision; PARTIAL: some members approved; RETURNED: sent back' }) state: string;
  @ApiProperty({ example: 12, description: 'Requests (kebele stage) or packages (higher stages) approved' }) done: number;
  @ApiProperty({ example: 15, description: 'Requests (kebele stage) or units with demand (higher stages) that should be approved' }) total: number;
  @ApiPropertyOptional({ example: 'Abebe Koyew', nullable: true, description: 'Kebele stage: who submitted the package; higher stages: who approved last' }) by: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'When that happened' }) at: Date | null;
  @ApiPropertyOptional({ example: true, description: 'Kebele stage: the package was submitted automatically at the deadline' }) auto?: boolean;
}

export class AllocationCardDto {
  @ApiProperty({ example: 6, description: 'Allocated MT (all types, or the `type` asked for), carry-over not included' }) mt: number;
  @ApiProperty({ example: 60 }) quintals: number;
  @ApiProperty({ example: 3 }) npsbMt: number;
  @ApiProperty({ example: 3 }) ureaMt: number;
  @ApiProperty({ example: 0 }) otherMt: number;
  @ApiProperty({ example: 0, description: 'MT already received by the unit' }) receivedMt: number;
  @ApiProperty({ example: 'Kebele Signed', description: 'Status of the allocation (or of the latest one, for a whole country)' }) status: string;
  @ApiProperty({ example: 1, description: 'How many allocations were summed (several regions at country level)' }) count: number;
}

export class UnitTotalsDto {
  @ApiProperty({ example: 2100, description: 'All fertilizer types (or the `type` asked for)' }) quintals: number;
  @ApiProperty({ example: 210 }) mt: number;
  @ApiProperty({ example: 400, description: 'Distinct farmers' }) farmers: number;
  @ApiProperty({ type: [TypeTotalDto] }) byType: TypeTotalDto[];
}

export class DrilldownChildDto {
  @ApiProperty({ example: 'KEBELE', description: 'Unit type, or FARMER at the farmer level' }) level: string;
  @ApiProperty({ example: 'KEB-01' }) id: string;
  @ApiProperty({ example: 'Wonji Gefersa' }) name: string;
  @ApiProperty({ example: 820.5, description: 'At the chosen stage (and type)' }) quintals: number;
  @ApiProperty({ example: 82.05 }) mt: number;
  @ApiProperty({ example: 140 }) farmers: number;
  @ApiProperty({ example: { NPS_B: 400, UREA: 420.5 }, description: 'Quintals per fertilizer type at the chosen stage' }) byType: Record<string, number>;
  @ApiPropertyOptional({
    example: { KEBELE_APPROVED: 820.5, WOREDA_APPROVED: 800, ZONE_APPROVED: 0 },
    description: 'Units: quintals at every stage'
  })
  stages?: Record<string, number>;
  @ApiPropertyOptional({ enum: TOTAL_STAGES, nullable: true, description: 'Units: the furthest stage its demand has reached' }) stage?: string | null;
  @ApiPropertyOptional({ example: true, description: 'Units: there is a level below to drill into' }) hasChildren?: boolean;
  @ApiPropertyOptional({ example: 'SUB-MEHER-2026-04821', description: 'Farmers: the season’s request' }) submissionId?: string;
  @ApiPropertyOptional({ example: 'KEBELE_APPROVED', description: 'Farmers: request status' }) status?: string;
  @ApiPropertyOptional({ example: 18, description: 'Farmers: requested quintals' }) requestedQtl?: number;
  @ApiPropertyOptional({ example: true, description: 'Farmers: counted in the official totals (approved by the kebele)' }) counted?: boolean;
}

export class DrilldownDto {
  @ApiProperty({ example: 'WOREDA' }) level: string;
  @ApiProperty({ example: { id: 'WOR-OR-ADAMA', name: 'Adama Woreda', type: 'WOREDA' } }) unit: { id: string; name: string; type: string };
  @ApiProperty({ example: 'MEHER-2026' }) seasonId: string;
  @ApiProperty({ enum: TOTAL_STAGES }) stage: string;
  @ApiPropertyOptional({ example: 'UREA', nullable: true }) fertilizerType: string | null;
  @ApiProperty({ type: [BreadcrumbItemDto] }) breadcrumb: BreadcrumbItemDto[];
  @ApiProperty({ type: UnitTotalsDto, description: 'The unit at the chosen stage' }) totals: UnitTotalsDto;
  @ApiProperty({ example: { KEBELE_APPROVED: { quintals: 2100, mt: 210, farmers: 400 } }, description: 'The unit at every stage' })
  stages: Record<string, StageTotalDto>;
  @ApiProperty({ type: [StageCardDto], description: 'The unit’s own approval and the next level’s, with state and approver; the cards of the screen' }) cards: StageCardDto[];
  @ApiProperty({ type: AllocationCardDto, nullable: true, description: 'The quota allocated to this unit for the season; null until one exists' }) allocation: AllocationCardDto | null;
  @ApiProperty({ example: 'KEBELE', description: 'What the children are: a unit type, or FARMER' }) childLevel: string;
  @ApiProperty({ type: [DrilldownChildDto] }) children: DrilldownChildDto[];
  @ApiPropertyOptional({ example: 236, description: 'Farmer level: requests in the season (all pages)' }) totalChildren?: number;
  @ApiPropertyOptional({ example: 1 }) page?: number;
  @ApiPropertyOptional({ example: 50 }) pageSize?: number;
  @ApiPropertyOptional({ nullable: true, description: 'Last change of these totals by an approval' }) lastEventAt: Date | null;
  @ApiPropertyOptional({ nullable: true, description: 'Last nightly rebuild' }) lastRebuildAt: Date | null;
}

export class RequestGroupDto {
  @ApiProperty({ example: 'SUBMITTED', description: 'Request status, or FARMER_DELETED' }) reason: string;
  @ApiProperty({ example: 12 }) requests: number;
  @ApiProperty({ example: 310.5 }) requestedQtl: number;
  @ApiProperty({ example: 0, description: 'Approved lines (partially approved requests only)' }) approvedQtl: number;
}

export class TotalsCheckDto {
  @ApiProperty() runAt: Date;
  @ApiProperty({ example: 1840 }) durationMs: number;
  @ApiProperty({ example: 9120 }) rowCount: number;
  @ApiProperty({ example: 0, description: 'Totals that differed from the approved demand (all units)' }) differenceCount: number;
  @ApiProperty({ example: [], description: 'The differences inside this unit' }) differences: unknown[];
}

export class DemandReconciliationDto {
  @ApiProperty({ example: 'WOR-OR-ADAMA' }) unitId: string;
  @ApiProperty({ example: 'Adama Woreda' }) unitName: string;
  @ApiProperty({ example: 'MEHER-2026' }) seasonId: string;
  @ApiProperty({ type: RequestGroupDto, description: 'Requests approved by the kebele: what the totals count' }) included: RequestGroupDto;
  @ApiProperty({ type: [RequestGroupDto], description: 'Requests left out: draft, pending, partially approved, returned, rejected, farmer deleted' })
  excluded: RequestGroupDto[];
  @ApiProperty({ example: 1840.5, description: 'Stored KEBELE_APPROVED total of the unit' }) totalQtl: number;
  @ApiProperty({ example: true, description: 'The stored total equals the approved quantities of the included requests' }) matches: boolean;
  @ApiPropertyOptional({ type: TotalsCheckDto, nullable: true, description: 'Latest nightly rebuild of the season' }) lastCheck: TotalsCheckDto | null;
}
