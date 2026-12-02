import { Body, Controller, Get, HttpCode, Post, Put, Version } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public } from '../../common/decorators';
import { AuthUser } from '../../common/types/auth-user';
import { DashboardService } from './dashboard.service';
import { DaDashboardService } from './da-dashboard.service';
import { KebeleDashboardService } from './kebele-dashboard.service';
import { WoredaDashboardService } from './woreda-dashboard.service';
import { ZoneDashboardService } from './zone-dashboard.service';
import { RegionDashboardService } from './region-dashboard.service';
import { MoaDashboardService } from './moa-dashboard.service';
import { CopilotAskDto } from './dto/copilot.dto';
import { SaveDashboardLayoutDto } from './dto/dashboard-layout.dto';

@ApiTags('Dashboards (REQ-1.6-001)')
@ApiBearerAuth()
@Controller()
export class DashboardController {
  constructor(
    private readonly svc: DashboardService,
    private readonly da: DaDashboardService,
    private readonly kebele: KebeleDashboardService,
    private readonly woreda: WoredaDashboardService,
    private readonly zone: ZoneDashboardService,
    private readonly region: RegionDashboardService,
    private readonly moa: MoaDashboardService
  ) {}

  @Get('meta')
  @Public()
  @ApiOperation({ summary: 'Public metadata: system metadata, roles, fertilizer types, languages' })
  meta() {
    return this.svc.meta();
  }

  @Get('bootstrap')
  @ApiOperation({ summary: 'Complete EFMIS_DATA object scoped to the caller (role / permissions / administrative area)' })
  bootstrap(@CurrentUser() user: AuthUser) {
    return this.svc.bootstrap(user);
  }

  @Get('dashboard/overview')
  @ApiOperation({ summary: 'Landing KPIs (HeroStats) and workflow pipeline' })
  overview(@CurrentUser() user: AuthUser) {
    return this.svc.overview(user);
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'Role-based dashboard widgets, deadlines, quick actions, and saved layout (REQ-1.6-001)' })
  dashboard(@CurrentUser() user: AuthUser) {
    return this.svc.dashboard(user);
  }

  @Version('1')
  @Get('dashboard/da')
  @ApiOperation({ summary: "The development agent's own dashboard: totals, what needs attention, demand, recent registrations (their kebele only)" })
  daDashboard(@CurrentUser() user: AuthUser) {
    return this.da.forAgent(user);
  }

  @Version('1')
  @Get('dashboard/kebele')
  @ApiOperation({ summary: "The kebele officer's own dashboard: review queue, demand, development agents, package status (their kebele only)" })
  kebeleDashboard(@CurrentUser() user: AuthUser) {
    return this.kebele.forOfficer(user);
  }

  @Version('1')
  @Get('dashboard/woreda')
  @ApiOperation({ summary: "The woreda officer's own dashboard: kebele packages waiting, progress per kebele, demand, adjustments, the woreda package (their woreda only)" })
  woredaDashboard(@CurrentUser() user: AuthUser) {
    return this.woreda.forOfficer(user);
  }

  @Version('1')
  @Get('dashboard/zone')
  @ApiOperation({ summary: "The zone officer's own dashboard: woreda packages waiting, progress per woreda, demand, adjustments, the zone package (their zone only)" })
  zoneDashboard(@CurrentUser() user: AuthUser) {
    return this.zone.forOfficer(user);
  }

  @Version('1')
  @Get('dashboard/region')
  @ApiOperation({ summary: "The regional officer's own dashboard: zone packages waiting, progress per zone, demand, adjustments, regional submission to MoA (their region only)" })
  regionDashboard(@CurrentUser() user: AuthUser) {
    return this.region.forOfficer(user);
  }

  @Version('1')
  @Get('dashboard/moa')
  @ApiOperation({ summary: "The ministry's national dashboard: KPIs, supply balance, region performance with map outlines, pipeline, decisions waiting, risks, activity" })
  moaDashboard(@CurrentUser() user: AuthUser) {
    return this.moa.forMoa(user);
  }

  @Get('dashboard/layout')
  @ApiOperation({ summary: 'Get saved per-user dashboard widget layout (REQ-1.6-001)' })
  getLayout(@CurrentUser() user: AuthUser) {
    return this.svc.getLayout(user);
  }

  @Put('dashboard/layout')
  @ApiOperation({ summary: 'Save per-user dashboard widget visibility & order (REQ-1.6-001)' })
  saveLayout(@CurrentUser() user: AuthUser, @Body() dto: SaveDashboardLayoutDto) {
    return this.svc.saveLayout(user, dto);
  }

  @Post('copilot/ask')
  @HttpCode(200)
  @ApiOperation({ summary: 'EFMIS Copilot: rule-based answers from live data { reply, action, time }' })
  ask(@Body() dto: CopilotAskDto, @CurrentUser() user: AuthUser) {
    return this.svc.ask(dto, user);
  }
}
