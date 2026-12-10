import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { SignatureDto } from '../../common/dto/signature.dto';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { paginate } from '../../common/utils/helpers';
import { QuotaRunsService } from './quota-runs.service';
import { QuotaService } from './quota.service';
import { QuotaLettersService } from './quota-letters.service';
import { PcFarmerAllocationService } from './pc-farmer-allocation.service';
import {
  AcknowledgePoDto, AdjustmentDecisionDto, AmendmentDecisionDto, AppealDto, BulkCreateChildAllocationsDto, ConcludeQuotaMeetingDto, CreateAdjustmentRequestDto, CreateAmendmentDto, CreateChildAllocationDto,
  CreateLettersDto, HandoverFarmerDto, SaveFarmerAllocationsDto, CreateMeetingPollDto, UpdateMeetingPollDto, VoteMeetingPollDto, CreateProcurementRequestDto, CreateQuotaMeetingDto, CreateQuotaRunDto, DeliveryUpdateDto, ProcurementStatusDto, ToggleAttendeeAttendanceDto, UpdateQuotaMeetingDto, UpdateQuotaWeightsDto
} from './dto/quota.dto';

@ApiTags('Quota Allocation (REQ-1.4)')
@ApiBearerAuth()
@Controller('quota')
export class QuotaController {
  constructor(
    private readonly runs: QuotaRunsService,
    private readonly quota: QuotaService,
    private readonly letters: QuotaLettersService,
    private readonly farmerAlloc: PcFarmerAllocationService
  ) {}

  @Get('weights')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Saved quota factor weights' })
  weights() {
    return this.runs.getWeights();
  }

  @Put('weights')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Change quota factor weights (must sum to 100; audited with justification)' })
  updateWeights(@Body() dto: UpdateQuotaWeightsDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.updateWeights(user, dto, ctx);
  }

  @Get('provisional')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Live provisional quota preview (EFMIS-QA-1.0) with factor breakdown per region' })
  @ApiQuery({ name: 'historical', required: false }) @ApiQuery({ name: 'soilIndex', required: false })
  @ApiQuery({ name: 'arrearsPenalty', required: false }) @ApiQuery({ name: 'totalMT', required: false })
  @ApiQuery({ name: 'season', required: false })
  provisional(@Query() q: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.runs.provisional(q, user);
  }

  @Post('runs/simulate')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Ephemeral simulation of provisional quota runs without persisting (REQ-1.4-001/003)' })
  simulateRun(@Body() dto: CreateQuotaRunDto, @CurrentUser() user: AuthUser) {
    return this.runs.simulateRun(dto, user);
  }

  @Get('arrears')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Scoped credit-arrears drill-down (Region -> Zone -> Woreda -> Kebele -> Farmer)' })
  @ApiQuery({ name: 'unitId', required: false })
  arrears(@CurrentUser() user: AuthUser, @Query('unitId') unitId?: string) {
    return this.quota.arrearsDrilldown(user, unitId);
  }

  @Get('regions')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Current regional quota table' })
  async regions(@CurrentUser() user: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return paginate(req, res, await this.runs.regionTable(user));
  }

  @Post('runs')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Compute and store a provisional quota run (or scenario)' })
  createRun(@Body() dto: CreateQuotaRunDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.createRun(user, dto, ctx);
  }

  @Get('runs')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Quota runs (newest first)' })
  listRuns(@CurrentUser() user: AuthUser) {
    return this.runs.listRuns(user);
  }

  @Get('runs/compare')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Compare runs side by side (?ids=RUN1,RUN2 or ?runA=...&runB=...)' })
  @ApiQuery({ name: 'ids', required: false })
  @ApiQuery({ name: 'runA', required: false })
  @ApiQuery({ name: 'runB', required: false })
  compareRuns(@Query('ids') ids?: string, @Query('runA') runA?: string, @Query('runB') runB?: string) {
    return this.runs.compareRuns({ ids, runA, runB });
  }

  @Get('runs/:id')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Quota run detail' })
  getRun(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.getRun(id, user);
  }

  @Post('runs/:id/publish')
  @HttpCode(200)
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Publish a provisional run (e-signed): official regional quotas, regions notified' })
  publishRun(@Param('id') id: string, @Body() dto: SignatureDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.publishRun(user, id, dto, ctx);
  }

  @Get('adjustment-requests')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Regional quota adjustment requests' })
  listRequests(@CurrentUser() user: AuthUser) {
    return this.runs.listRequests(user);
  }

  @Get('adjustment-requests/stats')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Adjustment request statistics' })
  requestStats(@CurrentUser() user: AuthUser) {
    return this.runs.requestStats(user);
  }

  @Post('adjustment-requests')
  @RequirePermissions('quota:request')
  @ApiOperation({ summary: 'Region requests a quota adjustment (justification + evidence)' })
  createRequest(@Body() dto: CreateAdjustmentRequestDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.createRequest(user, dto, ctx);
  }

  @Post('adjustment-requests/:id/review')
  @HttpCode(200)
  @RequirePermissions('quota:decide')
  @ApiOperation({ summary: 'Mark a request UNDER_REVIEW' })
  reviewRequest(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.reviewRequest(user, id);
  }

  @Post('adjustment-requests/:id/decide')
  @HttpCode(200)
  @RequirePermissions('quota:decide')
  @ApiOperation({ summary: 'Decide a request: APPROVED | PARTIALLY_APPROVED | REJECTED (e-signed)' })
  decideRequest(@Param('id') id: string, @Body() dto: AdjustmentDecisionDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.decideRequest(user, id, dto, ctx);
  }

  @Post('adjustment-requests/:id/appeal')
  @HttpCode(200)
  @RequirePermissions('quota:request')
  @ApiOperation({ summary: 'Appeal a rejected / partially approved decision' })
  appeal(@Param('id') id: string, @Body() dto: AppealDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.appeal(user, id, dto, ctx);
  }

  @Post('adjustment-requests/:id/appeal-decision')
  @HttpCode(200)
  @RequirePermissions('quota:decide')
  @ApiOperation({ summary: 'Final & binding appeal decision (e-signed)' })
  appealDecision(@Param('id') id: string, @Body() dto: AdjustmentDecisionDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.appealDecision(user, id, dto, ctx);
  }

  @Post('meetings')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Schedule a virtual quota allocation meeting (REQ-1.4-003)' })
  createMeeting(@Body() dto: CreateQuotaMeetingDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.createMeeting(user, dto, ctx);
  }

  @Get('meetings')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'List virtual quota allocation meetings' })
  listMeetings(@CurrentUser() user: AuthUser, @Query('season') season?: string) {
    return this.runs.listMeetings(user, season);
  }

  @Get('meetings/stakeholders')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Invitable stakeholder user accounts for meetings' })
  meetingStakeholders() {
    return this.runs.listStakeholderUsers();
  }

  @Get('meetings/:id/polls')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Polls prepared for a meeting (drafts visible to organisers only)' })
  listPolls(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.listPolls(user, id);
  }

  @Post('meetings/:id/polls')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Prepare a poll for a meeting' })
  createPoll(@Param('id') id: string, @Body() dto: CreateMeetingPollDto, @CurrentUser() user: AuthUser) {
    return this.runs.createPoll(user, id, dto);
  }

  @Patch('meetings/:id/polls/:pollId')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Edit a draft poll, or launch / close it' })
  updatePoll(@Param('id') id: string, @Param('pollId') pollId: string, @Body() dto: UpdateMeetingPollDto, @CurrentUser() user: AuthUser) {
    return this.runs.updatePoll(user, id, pollId, dto);
  }

  @Delete('meetings/:id/polls/:pollId')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Delete a poll' })
  deletePoll(@Param('id') id: string, @Param('pollId') pollId: string, @CurrentUser() user: AuthUser) {
    return this.runs.deletePoll(user, id, pollId);
  }

  @Post('meetings/:id/polls/:pollId/vote')
  @HttpCode(200)
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Cast or change your vote on an open poll' })
  votePoll(@Param('id') id: string, @Param('pollId') pollId: string, @Body() dto: VoteMeetingPollDto, @CurrentUser() user: AuthUser) {
    return this.runs.votePoll(user, id, pollId, dto);
  }

  @Post('meetings/:id/token')
  @HttpCode(200)
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'LiveKit room token for a quota meeting' })
  meetingToken(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.issueMeetingToken(user, id);
  }

  @Get('meetings/:id')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Virtual quota allocation meeting details' })
  getMeeting(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.getMeeting(user, id);
  }

  @Post('meetings/:id/join')
  @HttpCode(200)
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Join virtual quota allocation meeting' })
  joinMeeting(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.joinMeeting(user, id);
  }

  @Get('meetings/:id/minutes')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Auto-generate structured meeting minutes (REQ-1.4-003)' })
  meetingMinutes(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.runs.generateMeetingMinutes(user, id);
  }

  @Post('meetings/:id/conclude')
  @HttpCode(200)
  @RequirePermissions('quota:decide')
  @ApiOperation({ summary: 'Conclude virtual quota allocation meeting with agreed adjustments and minutes' })
  concludeMeeting(@Param('id') id: string, @Body() dto: ConcludeQuotaMeetingDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.concludeMeeting(user, id, dto, ctx);
  }

  @Patch('meetings/:id')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Reschedule or update virtual quota allocation meeting' })
  updateMeeting(@Param('id') id: string, @Body() dto: UpdateQuotaMeetingDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.updateMeeting(user, id, dto, ctx);
  }

  @Delete('meetings/:id')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Cancel/delete a scheduled virtual quota allocation meeting' })
  deleteMeeting(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.deleteMeeting(user, id, ctx);
  }

  @Patch('meetings/:id/attendees')
  @RequirePermissions('quota:generate')
  @ApiOperation({ summary: 'Manually toggle participant attendance (present/absent)' })
  toggleAttendee(@Param('id') id: string, @Body() dto: ToggleAttendeeAttendanceDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.runs.toggleAttendee(user, id, dto, ctx);
  }

  @Get('allocations')
  @RequirePermissions('quota:read', 'shipments:manage')
  @ApiOperation({ summary: 'Allocation lines (filters: level, parentId, regionId, status, season; lang=en|am)' })
  async allocations(
    @CurrentUser() user: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response,
    @Query('level') level?: string, @Query('parentId') parentId?: string, @Query('regionId') regionId?: string,
    @Query('status') status?: string, @Query('season') season?: string, @Query('lang') lang?: string
  ) {
    return paginate(req, res, await this.quota.list(user, { level, parentId, regionId, status, season }, lang));
  }

  @Get('allocations/downward')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Downward dispatch table: every line below the regional line' })
  async downward(
    @CurrentUser() user: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response,
    @Query('regionId') regionId?: string, @Query('lang') lang?: string, @Query('season') season?: string
  ) {
    return paginate(req, res, await this.quota.downward(user, regionId, lang, season));
  }

  @Get('my-allocation')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: "Read-only view of the user's own unit allocation (REQ-1.4-008)" })
  myAllocation(@CurrentUser() user: AuthUser, @Query('lang') lang?: string, @Query('season') season?: string) {
    return this.quota.myAllocation(user, lang, season);
  }

  @Get('union-store-stock')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Physical stock held at the Union Store warehouse for the signed-in Union' })
  unionStoreStock(@CurrentUser() user: AuthUser) {
    return this.quota.unionStoreStock(user);
  }

  @Get('pc/warehouse')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'PC warehouse: received, given to farmers and carry-over per season' })
  pcWarehouse(@CurrentUser() user: AuthUser) {
    return this.farmerAlloc.warehouse(user);
  }

  @Get('allocations/:id/farmers')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'A PC allocation split among its farmers: approved demand, proposal and saved amounts' })
  farmerProposal(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.farmerAlloc.proposal(user, id);
  }

  @Put('allocations/:id/farmers')
  @RequirePermissions('quota:farmer-allocate')
  @ApiOperation({ summary: 'Save the farmer split of a PC allocation' })
  saveFarmerAllocations(@Param('id') id: string, @Body() dto: SaveFarmerAllocationsDto, @CurrentUser() user: AuthUser) {
    return this.farmerAlloc.save(user, id, dto.items);
  }

  @Post('allocations/:id/farmers/:farmerId/handover')
  @RequirePermissions('quota:farmer-allocate')
  @ApiOperation({ summary: 'Settle payment / verify voucher and confirm physical handover of a farmer allocation from PC store stock' })
  handoverToFarmer(
    @Param('id') id: string,
    @Param('farmerId') farmerId: string,
    @Body() dto: HandoverFarmerDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    return this.farmerAlloc.handover(user, id, farmerId, dto, ctx);
  }

  @Get('allocations/:id')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Allocation detail with remaining capacity, children, amendments and history' })
  allocation(@Param('id') id: string, @CurrentUser() user: AuthUser, @Query('lang') lang?: string) {
    return this.quota.detail(user, id, lang);
  }

  @Get('allocations/:id/recommendation')
  @RequirePermissions('quota:allocate')
  @ApiOperation({ summary: 'Recommended split among child units (70% historical, 30% equal)' })
  recommendation(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.quota.recommendation(user, id);
  }

  @Post('allocations/:id/children')
  @RequirePermissions('quota:allocate')
  @ApiOperation({ summary: 'Allocate downward under an approved line' })
  createChild(@Param('id') id: string, @Body() dto: CreateChildAllocationDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.createChild(user, id, dto, ctx);
  }

  @Post('allocations/:id/children/bulk')
  @RequirePermissions('quota:allocate')
  @ApiOperation({ summary: 'Bulk allocate downward to multiple child units under an approved line' })
  createChildrenBulk(@Param('id') id: string, @Body() dto: BulkCreateChildAllocationsDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.createChildrenBulk(user, id, dto, ctx);
  }

  @Post('allocations/:id/approve')
  @HttpCode(200)
  @RequirePermissions('quota:allocate')
  @ApiOperation({ summary: 'Approve (e-sign) an allocation at its own level' })
  approve(@Param('id') id: string, @Body() dto: SignatureDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.approve(user, id, dto, ctx);
  }

  @Post('allocations/:id/acknowledge')
  @HttpCode(200)
  @RequirePermissions('quota:acknowledge', 'quota:allocate')
  @ApiOperation({ summary: 'Acknowledge receipt of an allocation' })
  acknowledge(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.acknowledge(user, id, ctx);
  }

  @Patch('allocations/:id/delivery')
  @RequirePermissions('integrations:write', 'quota:allocate')
  @ApiOperation({ summary: 'Delivery tracking / reconciliation update' })
  delivery(@Param('id') id: string, @Body() dto: DeliveryUpdateDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.updateDelivery(user, id, dto, ctx);
  }

  @Get('amendments')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Quota amendments (filter: status)' })
  amendments(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.quota.listAmendments(user, status);
  }

  @Get('allocations/:id/versions')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Version history and side-by-side comparison snapshots for an allocation' })
  allocationVersions(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.quota.getAllocationVersions(user, id);
  }

  @Post('allocations/:id/amendments/preview')
  @HttpCode(200)
  @RequirePermissions('quota:amend')
  @ApiOperation({ summary: 'Preview amendment impact analysis without saving' })
  previewAmendment(@Param('id') id: string, @Body() dto: CreateAmendmentDto, @CurrentUser() user: AuthUser) {
    return this.quota.previewAmendment(user, id, dto);
  }

  @Post('allocations/:id/amendments')
  @RequirePermissions('quota:amend')
  @ApiOperation({ summary: 'Request a formal amendment (with impact analysis)' })
  createAmendment(@Param('id') id: string, @Body() dto: CreateAmendmentDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.createAmendment(user, id, dto, ctx);
  }

  @Post('amendments/:id/decide')
  @HttpCode(200)
  @RequirePermissions('quota:amend', 'quota:decide')
  @ApiOperation({ summary: 'Approve / reject an amendment (original authorising level or higher; e-signed)' })
  decideAmendment(@Param('id') id: string, @Body() dto: AmendmentDecisionDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.quota.decideAmendment(user, id, dto, ctx);
  }

  @Post('letters')
  @RequirePermissions('quota:letter')
  @ApiOperation({ summary: 'Issue e-signed quota letters to regional bureaus' })
  createLetters(@Body() dto: CreateLettersDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.letters.createLetters(user, dto, ctx);
  }

  @Post('letters/:id/sign')
  @HttpCode(200)
  @RequirePermissions('quota:letter')
  @ApiOperation({ summary: 'Digitally sign a quota letter under Proclamation No. 1078/2018' })
  signLetter(@Param('id') id: string, @Body() dto: SignatureDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.letters.signLetter(user, id, dto, ctx);
  }

  @Get('letters')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Quota letters' })
  listLetters(@CurrentUser() user: AuthUser) {
    return this.letters.listLetters(user);
  }

  @Get('letters/:id')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Quota letter (regional reading marks it READ)' })
  getLetter(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.letters.getLetter(user, id);
  }

  @Get('letters/:id/print')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Print-ready HTML letter' })
  async printLetter(@Param('id') id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const html = await this.letters.printLetter(user, id);
    res.type('html').send(html);
  }

  @Get('letters/:id/pdf')
  @RequirePermissions('quota:read')
  @ApiOperation({ summary: 'Download official PDF with letterhead and digital signature seal' })
  async exportPdf(@Param('id') id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const file = await this.letters.exportPdf(user, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${file.filename}"`);
    res.send(file.buffer);
  }

  @Post('letters/:id/acknowledge')
  @HttpCode(200)
  @RequirePermissions('quota:acknowledge')
  @ApiOperation({ summary: 'Acknowledge receipt of a quota letter' })
  acknowledgeLetter(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.letters.acknowledgeLetter(user, id, ctx);
  }

  @Post('procurement-requests')
  @RequirePermissions('po:transmit')
  @ApiOperation({ summary: 'Generate & transmit the automatic procurement request / PO to EABC (e-signed)' })
  createPo(@Body() dto: CreateProcurementRequestDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.letters.createProcurementRequest(user, dto, ctx);
  }

  @Get('procurement-requests')
  @RequirePermissions('quota:read', 'integrations:read')
  @ApiOperation({ summary: 'Procurement requests' })
  listPos() {
    return this.letters.listProcurementRequests();
  }

  @Get('procurement-requests/:id')
  @RequirePermissions('quota:read', 'integrations:read')
  @ApiOperation({ summary: 'Procurement request detail' })
  getPo(@Param('id') id: string) {
    return this.letters.getProcurementRequest(id);
  }

  @Post('procurement-requests/:id/acknowledge')
  @HttpCode(200)
  @RequirePermissions('po:acknowledge')
  @ApiOperation({ summary: 'EABC acknowledges PO and logs initial tender reference (REQ-1.4-010)' })
  acknowledgePo(@Param('id') id: string, @Body() dto: AcknowledgePoDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.letters.acknowledgeProcurementRequest(user, id, dto, ctx);
  }

  @Post('procurement-requests/:id/status')
  @HttpCode(200)
  @RequirePermissions('po:acknowledge')
  @ApiOperation({ summary: 'EABC status update: RECEIVED | ACKNOWLEDGED | PROCESSING | CLARIFICATION_REQUESTED' })
  poStatus(@Param('id') id: string, @Body() dto: ProcurementStatusDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.letters.updateProcurementStatus(user, id, dto, ctx);
  }
}
