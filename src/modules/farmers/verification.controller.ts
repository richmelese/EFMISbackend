import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { paginate } from '../../common/utils/helpers';
import { ChangesQueryDto, IssuesQueryDto, ReconciliationExportQueryDto, RegistryRunQueryDto, UnitQueryDto } from './dto/farmer.dto';
import { ChangeProposalDto, ReconciliationDto, RegistryRunDto, VerificationIssueDto } from './dto/farmer-view.dto';
import { FarmerRegistrySyncService } from './registry-sync.service';

/** Re-verification, Fayda / ATI changes and reconciliation of the farmer registry (REQ-1.1-003/-004, REQ-1.5-003). */
@ApiTags('Farmers (REQ-1.1)')
@ApiBearerAuth()
@Controller('farmers/verification')
export class VerificationController {
  constructor(private readonly sync: FarmerRegistrySyncService) {}

  @Post('run')
  @HttpCode(200)
  @RequirePermissions('farmers:reconcile')
  @ApiOperation({ summary: 'Repeat the pending Fayda / NRLAIS / ATI checks and compare verified farmers for changes, in your area (the nightly job does the same)' })
  @ApiOkResponse({ type: RegistryRunDto })
  run(@Query() q: RegistryRunQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.sync.run(user, q, ctx);
  }

  @Get('issues')
  @RequirePermissions('farmers:reconcile')
  @ApiOperation({ summary: 'Farmers in your area with a check pending or failed, or changes to review (paged via page/pageSize)' })
  @ApiOkResponse({ type: VerificationIssueDto, isArray: true, description: 'Total count in the X-Total-Count header when paged' })
  async issues(@Query() q: IssuesQueryDto, @CurrentUser() user: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return paginate(req, res, await this.sync.issues(user, q.unitId));
  }

  @Get('changes')
  @RequirePermissions('farmers:reconcile')
  @ApiOperation({ summary: 'Changes Fayda or ATI report for farmers in your area, to accept or reject' })
  @ApiOkResponse({ type: ChangeProposalDto, isArray: true })
  changes(@Query() q: ChangesQueryDto, @CurrentUser() user: AuthUser) {
    return this.sync.changes(user, q);
  }

  @Get('report')
  @RequirePermissions('farmers:reconcile')
  @ApiOperation({ summary: 'Reconciliation report: verification state per unit directly below the chosen one' })
  @ApiOkResponse({ type: ReconciliationDto })
  report(@Query() q: UnitQueryDto, @CurrentUser() user: AuthUser) {
    return this.sync.report(user, q.unitId);
  }

  @Get('report/export')
  @RequirePermissions('farmers:reconcile')
  @ApiOperation({ summary: 'The reconciliation report as CSV or Excel (the export is audited)' })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiOkResponse({ description: 'The file (attachment)', schema: { type: 'string', format: 'binary' } })
  async export(@Query() q: ReconciliationExportQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res() res: Response) {
    const file = await this.sync.exportReport(user, q.unitId, q.format ?? 'csv', ctx);
    res.attachment(file.fileName).type(file.type).send(file.body);
  }
}
