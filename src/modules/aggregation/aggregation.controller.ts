import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { nowStamp, toCsv } from '../../common/utils/helpers';
import { isNational, unitVisible } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { COUNTRY_UNIT_ID } from '../admin-units/admin-unit-backfill';
import { AuditService } from '../audit/audit.service';
import { AggregationService } from './aggregation.service';
import { DrilldownService } from './drilldown.service';
import { DrilldownDto, DrilldownQueryDto, DemandReconciliationDto, DemandReconciliationQueryDto } from './dto/drilldown.dto';

@ApiTags('Aggregation & Drill-down (REQ-1.2-001, REQ-INT-006)')
@ApiBearerAuth()
@Controller('aggregation')
export class AggregationController {
  constructor(
    private readonly aggregation: AggregationService,
    private readonly drill: DrilldownService,
    private readonly adminUnits: AdminUnitsService,
    private readonly audit: AuditService
  ) {}

  /** National views list regions; field officers see only their own (IMPLEMENTATION_ROADMAP §5, decision 4). */
  private async regionVisible(user: AuthUser): Promise<(regionId: string) => boolean> {
    if (isNational(user)) return () => true;
    const refs = new Map<string, boolean>();
    for (const r of await this.adminUnits.children(COUNTRY_UNIT_ID)) refs.set(r.id, unitVisible(user, { regionId: r.id, path: r.path }));
    return id => refs.get(id) ?? false;
  }

  @Get('drilldown')
  @RequirePermissions('aggregation:read')
  @ApiOperation({
    summary: 'Drill-down National -> Region -> Zone -> Woreda -> Kebele -> Farmer from the real totals, per stage and fertilizer type (format=csv to export)'
  })
  @ApiOkResponse({ type: DrilldownDto })
  async drilldown(
    @Query() query: DrilldownQueryDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response
  ) {
    const result = await this.drill.drilldown(user, query);
    if (query.format !== 'csv') return result;
    await this.audit.record(user, 'DATA_EXPORT', `AGGREGATION/${result.level}/${result.unit.id}`, { format: 'csv', seasonId: result.seasonId, stage: result.stage }, ctx);
    res.type('text/csv').attachment(`efmis-${result.level.toLowerCase()}-${result.unit.id}-${result.seasonId}.csv`);
    const types = [...new Set(result.children.flatMap(c => Object.keys(c.byType)))].sort();
    const rows: unknown[][] = result.children.map(c => [c.level, c.id, c.name, c.quintals, c.mt, ...types.map(t => c.byType[t] ?? 0), c.farmers, c.stage ?? c.status ?? '']);
    rows.push([`Exported ${nowStamp()} by ${user.name}; season ${result.seasonId}; stage ${result.stage}; approved records only; quantities in quintals (1 MT = 10 qtl)`]);
    return toCsv(['Level', 'ID', 'Name', 'Quintals', 'MT', ...types.map(t => `${t} (qtl)`), 'Farmers', 'Stage / status'], rows);
  }

  @Get('reconciliation')
  @RequirePermissions('aggregation:read')
  @ApiOperation({ summary: 'What the totals of a unit include (kebele-approved requests) and leave out, and the latest nightly check' })
  @ApiOkResponse({ type: DemandReconciliationDto })
  reconciliation(@Query() query: DemandReconciliationQueryDto, @CurrentUser() user: AuthUser) {
    return this.drill.reconciliation(user, query);
  }

  @Get('national')
  @RequirePermissions('national:read', 'aggregation:read')
  @ApiOperation({ summary: 'Gross national demand with reconciliation against regional approvals (REQ-1.3-001)' })
  async national(@CurrentUser() user: AuthUser) {
    const summary = await this.aggregation.nationalSummary();
    const visible = await this.regionVisible(user);
    return { ...summary, regions: summary.regions.filter(r => visible(r.id)), regionsWithPartialData: summary.regionsWithPartialData.filter(r => visible(r.id)) };
  }
}
