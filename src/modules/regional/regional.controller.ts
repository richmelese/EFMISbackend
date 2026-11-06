import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiOkResponse, ApiConsumes, ApiOperation, ApiProduces, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import {
  ManualFallbackDto,
  PrepareSubmissionDto,
  EvaluateAlertsDto,
  ReturnSubmissionDto,
  SendForApprovalDto,
  SoilOverlayQueryDto,
  TrendsQueryDto,
  SubmitRegionDto,
  UploadSubmissionDocumentDto,
  WithdrawSubmissionDto
} from './dto/regional.dto';
import { InboxItemDto, EvaluateAlertsResultDto, RegionalTrendsDto, SoilOverlayDto } from './dto/regional-analysis.dto';
import { RegionalService } from './regional.service';
import { AcknowledgeResultDto, QualityReportDto, SubmissionComparisonDto, SubmissionVersionDto } from './dto/regional-submission.dto';
import { RegionalSubmission } from './entities/regional-submission.entity';
import { RegionalSubmissionDocument } from './entities/regional-submission-document.entity';
import { RegionalReportsService } from './regional-reports.service';
import { TABLE_EXPORT_TYPES } from '../../common/utils/table-export';
import { AuditService } from '../audit/audit.service';
import { RegionalAnalysisExportQueryDto, RegionalSubmissionExportQueryDto } from './dto/regional.dto';
import { INBOX_STATUSES, RegionalTrackingService } from './regional-tracking.service';
import { OVERLAY_LAYERS, RegionalAnalysisService } from './analysis/regional-analysis.service';
import { RegionalAlertsService } from './analysis/regional-alerts.service';

@ApiTags('Regions — Analysis & MoA Submission (REQ-1.2-005/007, REQ-1.3-002)')
@ApiBearerAuth()
@Controller('regions')
export class RegionalController {
  constructor(
    private readonly regional: RegionalService,
    private readonly tracking: RegionalTrackingService,
    private readonly reports: RegionalReportsService,
    private readonly audit: AuditService,
    private readonly analytics: RegionalAnalysisService,
    private readonly regionalAlerts: RegionalAlertsService
  ) {}

  @Get()
  @RequirePermissions('aggregation:read', 'users:manage')
  @ApiOperation({ summary: 'Nested regions -> zones -> woredas -> kebeles (non-national users see their own region)' })
  list(@CurrentUser() user: AuthUser) {
    return this.regional.list(user);
  }

  @Get('submissions/inbox')
  @RequirePermissions('national:read')
  @ApiQuery({ name: 'status', required: false, enum: INBOX_STATUSES })
  @ApiOkResponse({ type: [InboxItemDto] })
  @ApiOperation({ summary: 'MoA inbox: regional submissions sent to the Ministry, newest first (national users)' })
  inbox(@Query('status') status: string | undefined, @CurrentUser() user: AuthUser) {
    return this.tracking.inbox(user, status);
  }

  @Get(':id')
  @RequirePermissions('aggregation:read')
  @ApiOperation({ summary: 'One region with its nested hierarchy' })
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.regional.get(id, user);
  }

  @Get(':id/soil-overlay')
  @ApiOkResponse({ type: SoilOverlayDto })
  @RequirePermissions('region:analyze')
  @ApiQuery({ name: 'layer', required: false, enum: OVERLAY_LAYERS })
  @ApiOperation({ summary: 'Approved demand vs NSIS soil need per zone or woreda: difference %, suggestion, confidence, hotspots (REQ-1.3-002)' })
  async soilOverlay(@Param('id') id: string, @Query() q: SoilOverlayQueryDto, @CurrentUser() user: AuthUser) {
    const region = await this.regional.regionRow(id, user);
    return this.analytics.soilOverlay(region, await this.regional.seasonOf(q.seasonId), q.layer, q.level);
  }

  @Get(':id/trends')
  @ApiOkResponse({ type: RegionalTrendsDto })
  @RequirePermissions('region:analyze')
  @ApiOperation({ summary: 'Approved demand per season and fertilizer type for the region and its zones (REQ-1.2-005)' })
  async trends(@Param('id') id: string, @Query() q: TrendsQueryDto, @CurrentUser() user: AuthUser) {
    return this.analytics.trends(await this.regional.regionRow(id, user), q.type ?? q.fertilizerType);
  }

  @Post(':id/alerts/evaluate')
  @HttpCode(200)
  @ApiOkResponse({ type: EvaluateAlertsResultDto })
  @RequirePermissions('region:analyze')
  @ApiOperation({ summary: 'Run the expert alert rules now (anomaly, pending approval, soil mismatch, discrepancy); also runs hourly (REQ-1.2-006)' })
  async evaluateAlerts(@Param('id') id: string, @Body() dto: EvaluateAlertsDto, @CurrentUser() user: AuthUser) {
    const region = await this.regional.regionRow(id, user, true);
    return this.regionalAlerts.evaluate(region, await this.regional.seasonOf(dto.seasonId));
  }

  @Get(':id/analysis/export')
  @RequirePermissions('region:analyze')
  @ApiProduces(...Object.values(TABLE_EXPORT_TYPES))
  @ApiOkResponse({ description: 'The analysis report (attachment)', schema: { type: 'string', format: 'binary' } })
  @ApiOperation({ summary: 'Regional analysis report (overlay, hotspots, trends, open alerts) as PDF, Excel or CSV; audited' })
  async exportAnalysis(@Param('id') id: string, @Query() q: RegionalAnalysisExportQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res() res: Response) {
    const file = await this.reports.analysisReport(user, id, q.seasonId, q.level ?? 'zone', q.format);
    await this.audit.record(user, 'DATA_EXPORT', `REGIONAL_ANALYSIS/${file.regionId}`, { format: q.format, rows: file.rows, seasonId: q.seasonId ?? null, level: q.level ?? 'zone' }, { ...ctx, unitId: file.regionId });
    res.attachment(file.fileName).type(file.type).send(file.body);
  }

  @Get(':id/submissions/:sid/export')
  @RequirePermissions('region:review', 'region:approve', 'national:read')
  @ApiProduces(...Object.values(TABLE_EXPORT_TYPES))
  @ApiOkResponse({ description: 'The submission package (attachment)', schema: { type: 'string', format: 'binary' } })
  @ApiOperation({ summary: 'Submission package (summary, zones, checks, approval history, receipt) as PDF, Excel or CSV; audited' })
  async exportSubmission(@Param('id') id: string, @Param('sid') sid: string, @Query() q: RegionalSubmissionExportQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res() res: Response) {
    const file = await this.reports.submissionPackage(user, id, sid, q.format);
    await this.audit.record(user, 'REGIONAL_SUBMISSION_DOWNLOADED', sid, { format: q.format, rows: file.rows }, { ...ctx, unitId: file.regionId });
    res.attachment(file.fileName).type(file.type).send(file.body);
  }

  @ApiOkResponse({ type: QualityReportDto })
  @Get(':id/pre-submission-check')
  @RequirePermissions('region:review', 'region:approve', 'region:submit', 'national:read')
  @ApiQuery({ name: 'seasonId', required: false })
  @ApiOperation({ summary: 'Data-quality checks run before submission to MoA' })
  preSubmissionCheck(@Param('id') id: string, @Query('seasonId') seasonId: string | undefined, @CurrentUser() user: AuthUser) {
    return this.regional.preSubmissionCheck(id, user, seasonId);
  }

  @ApiCreatedResponse({ type: RegionalSubmission })
  @Post(':id/submissions/prepare')
  @RequirePermissions('region:review')
  @ApiOperation({ summary: 'Regional expert prepares a new submission draft from the regional package' })
  prepare(@Param('id') id: string, @Body() dto: PrepareSubmissionDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.regional.prepare(id, dto, user, ctx);
  }

  @ApiOkResponse({ type: RegionalSubmission })
  @Post(':id/submissions/:sid/send-for-approval')
  @HttpCode(200)
  @RequirePermissions('region:review')
  @ApiOperation({ summary: 'Regional expert sends the prepared submission draft to the Regional Bureau Head' })
  sendForApproval(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Body() dto: SendForApprovalDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.regional.sendForApproval(id, sid, dto, user, ctx);
  }

  @ApiOkResponse({ type: RegionalSubmission })
  @Post(':id/submissions/:sid/approve')
  @HttpCode(200)
  @RequirePermissions('region:approve')
  @ApiOperation({ summary: 'Regional Bureau Head signs and approves the submission, queuing dispatch to MoA' })
  approveAndSubmit(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Body() dto: SubmitRegionDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.regional.approveAndSubmit(id, sid, dto, user, ctx);
  }

  @ApiOkResponse({ type: RegionalSubmission })
  @Post(':id/submissions/:sid/return')
  @HttpCode(200)
  @RequirePermissions('region:approve')
  @ApiOperation({ summary: 'Regional Bureau Head returns the submission to the expert for revision' })
  returnSubmission(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Body() dto: ReturnSubmissionDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.regional.returnSubmission(id, sid, dto, user, ctx);
  }

  @ApiOkResponse({ type: RegionalSubmission })
  @Post(':id/submissions/:sid/withdraw')
  @HttpCode(200)
  @RequirePermissions('region:approve')
  @ApiOperation({ summary: 'Regional Bureau Head withdraws a pending or unacknowledged submission' })
  withdrawSubmission(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Body() dto: WithdrawSubmissionDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.regional.withdrawSubmission(id, sid, dto, user, ctx);
  }

  @ApiOkResponse({ type: RegionalSubmission })
  @Post(':id/submissions/:sid/manual-fallback')
  @HttpCode(200)
  @RequirePermissions('region:approve')
  @ApiOperation({ summary: 'Mark submission as dispatched via manual channel if electronic delivery fails' })
  manualFallback(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @Body() dto: ManualFallbackDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.regional.manualFallback(id, sid, dto, user, ctx);
  }

  @ApiCreatedResponse({ type: RegionalSubmissionDocument })
  @Post(':id/submissions/:sid/documents')
  @RequirePermissions('region:review')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        documentType: { type: 'string', example: 'SOIL_ANALYSIS' }
      }
    }
  })
  @ApiOperation({ summary: 'Attach supporting evidence/document to a draft submission' })
  attachDocument(
    @Param('id') id: string,
    @Param('sid') sid: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadSubmissionDocumentDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.regional.attachDocument(id, sid, file, dto.documentType, user, ctx);
  }

  @ApiOkResponse({ type: [RegionalSubmissionDocument] })
  @Get(':id/submissions/:sid/documents')
  @RequirePermissions('region:review', 'region:approve', 'national:read')
  @ApiOperation({ summary: 'List supporting documents attached to a regional submission' })
  listDocuments(@Param('id') id: string, @Param('sid') sid: string, @CurrentUser() user: AuthUser) {
    return this.regional.listDocuments(id, sid, user);
  }

  @Get(':id/submissions/:sid/download')
  @RequirePermissions('region:review', 'region:approve', 'national:read')
  @ApiOkResponse({ description: 'The submission package (attachment)', schema: { type: 'object', additionalProperties: true } })
  @ApiOperation({ summary: 'Download the frozen submission package as JSON (manual fallback); audited' })
  async download(@Param('id') id: string, @Param('sid') sid: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res({ passthrough: true }) res: Response) {
    const file = await this.tracking.download(id, sid, user, ctx);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    return file.body;
  }

  @ApiOkResponse({ type: [SubmissionVersionDto] })
  @Get(':id/submissions')
  @RequirePermissions('region:review', 'region:approve', 'region:submit', 'national:read')
  @ApiQuery({ name: 'full', required: false, enum: ['true', 'false'] })
  @ApiQuery({ name: 'seasonId', required: false })
  @ApiOperation({ summary: 'Submission versions (full=true includes the payload)' })
  submissions(
    @Param('id') id: string,
    @Query('full') full: string | undefined,
    @Query('seasonId') seasonId: string | undefined,
    @CurrentUser() user: AuthUser
  ) {
    return this.regional.listSubmissions(id, String(full) === 'true', user, seasonId);
  }

  @ApiOkResponse({ type: SubmissionComparisonDto })
  @Get(':id/submissions/compare')
  @RequirePermissions('region:review', 'region:approve', 'region:submit', 'national:read')
  @ApiQuery({ name: 'from', required: true })
  @ApiQuery({ name: 'to', required: true })
  @ApiQuery({ name: 'seasonId', required: false })
  @ApiOperation({ summary: 'Compare two submission versions' })
  compare(
    @Param('id') id: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('seasonId') seasonId: string | undefined,
    @CurrentUser() user: AuthUser
  ) {
    return this.regional.compareSubmissions(id, Number(from), Number(to), user, seasonId);
  }

  @ApiOkResponse({ type: AcknowledgeResultDto })
  @Post(':id/submissions/:sid/acknowledge')
  @HttpCode(200)
  @RequirePermissions('national:edit')
  @ApiOperation({ summary: 'MoA acknowledges receipt of a regional submission' })
  acknowledge(@Param('id') id: string, @Param('sid') sid: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.regional.acknowledge(id, sid, user, ctx);
  }
}
