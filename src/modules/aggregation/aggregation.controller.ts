import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { isNational, unitVisible } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { COUNTRY_UNIT_ID } from '../admin-units/admin-unit-backfill';
import { AuditService } from '../audit/audit.service';
import { AggregationService } from './aggregation.service';
import { DrilldownService } from './drilldown.service';
import { DrilldownDto, DrilldownExportQueryDto, DrilldownQueryDto, DemandReconciliationDto, DemandReconciliationQueryDto } from './dto/drilldown.dto';
import { TABLE_EXPORT_TYPES } from '../../common/utils/table-export';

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
  @ApiOperation({ summary: 'Drill-down National -> Region -> Zone -> Woreda -> Kebele -> Farmer from the real totals, per stage and fertilizer type' })
  @ApiOkResponse({ type: DrilldownDto })
  drilldown(@Query() query: DrilldownQueryDto, @CurrentUser() user: AuthUser) {
    return this.drill.drilldown(user, query);
  }

  @Get('export')
  @RequirePermissions('aggregation:read')
  @ApiOperation({ summary: 'A drill-down level as Excel, CSV or PDF, with the export time, user, filters and definitions (audited)' })
  @ApiProduces(...Object.values(TABLE_EXPORT_TYPES))
  @ApiOkResponse({ description: 'The file (attachment)', schema: { type: 'string', format: 'binary' } })
  async export(@Query() query: DrilldownExportQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res() res: Response) {
    const file = await this.drill.exportLevel(user, query, query.format);
    await this.audit.record(user, 'DATA_EXPORT', `AGGREGATION/${file.level}/${file.unitId}`, {
      format: query.format, rows: file.rows, seasonId: query.seasonId ?? null, stage: query.stage ?? 'KEBELE_APPROVED', type: query.type ?? null
    }, { ...ctx, unitId: file.unitId === COUNTRY_UNIT_ID ? null : file.unitId });
    res.attachment(file.fileName).type(file.type).send(file.body);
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
