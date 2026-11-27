import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { TABLE_EXPORT_TYPES } from '../../../common/utils/table-export';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../../common/decorators';
import { AuthUser, RequestContext } from '../../../common/types/auth-user';
import { AreaReviewService } from './area-review.service';
import { DemandPackagesService } from './demand-packages.service';
import {
  CreatePackageAdjustmentDto, CreatePackageCommentDto, PackageAdjustmentDto, PackageCommentDto, PackageDecisionDto, PackageDecisionResultDto,
  PackageDetailDto, OpenPackagesQueryDto, PackageExportQueryDto, PackageMetricsDto, PackageMetricsQueryDto, PackageQueueItemDto, PackageQueueQueryDto
} from './dto/area-review.dto';
import { CurrentKebelePackageQueryDto, DemandPackageDto, SubmitPackageDto } from './dto/demand-package.dto';

@ApiTags('Demand Packages (REQ-1.2-001, REQ-1.2-003, REQ-1.2-004)')
@ApiBearerAuth()
@Controller('reviews/packages')
export class DemandPackagesController {
  constructor(
    private readonly packages: DemandPackagesService,
    private readonly review: AreaReviewService
  ) {}

  @Get()
  @RequirePermissions('woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: 'Review queue: the kebele packages (level=woreda), woreda packages (level=zone) or zone packages (level=region) submitted in your area' })
  @ApiOkResponse({ type: PackageQueueItemDto, isArray: true })
  queue(@Query() query: PackageQueueQueryDto, @CurrentUser() user: AuthUser) {
    return this.review.queue(user, query);
  }

  @Get('metrics')
  @RequirePermissions('woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: 'Review dashboard figures: waiting packages, status counts, approval time per unit, large adjustments' })
  @ApiOkResponse({ type: PackageMetricsDto })
  metrics(@Query() query: PackageMetricsQueryDto, @CurrentUser() user: AuthUser) {
    return this.review.metrics(user, query);
  }

  @Get('open')
  @RequirePermissions('woreda:review', 'zone:review')
  @ApiOperation({ summary: 'The woreda (level=woreda) or zone (level=zone) packages still being put together in your area: approved members stored, not yet submitted to the next level' })
  @ApiOkResponse({ type: PackageQueueItemDto, isArray: true })
  open(@Query() query: OpenPackagesQueryDto, @CurrentUser() user: AuthUser) {
    return this.review.open(user, query);
  }

  @Get('kebele/current')
  @RequirePermissions('kebele:review', 'woreda:review', 'zone:review', 'region:review')
  @ApiOperation({
    summary: "A kebele's demand package for a season: the open one with the approved requests it would submit, or the latest revision"
  })
  @ApiOkResponse({ type: DemandPackageDto })
  current(@Query() query: CurrentKebelePackageQueryDto, @CurrentUser() user: AuthUser) {
    return this.packages.current(user, query);
  }

  @Get(':id')
  @RequirePermissions('kebele:review', 'woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: 'A package with its members, lines, adjustments, version history, comments and the actions open to you' })
  @ApiOkResponse({ type: PackageDetailDto })
  detail(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.review.detail(user, id);
  }

  @Get(':id/export')
  @RequirePermissions('kebele:review', 'woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: 'A package as Excel, CSV or PDF (totals, members, adjustments), with the export details (audited)' })
  @ApiProduces(...Object.values(TABLE_EXPORT_TYPES))
  @ApiOkResponse({ description: 'The file (attachment)', schema: { type: 'string', format: 'binary' } })
  async export(@Param('id') id: string, @Query() query: PackageExportQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res() res: Response) {
    const file = await this.review.exportPackage(user, id, query.format, ctx);
    res.attachment(file.fileName).type(file.type).send(file.body);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions('kebele:review', 'woreda:review', 'zone:review')
  @ApiOperation({
    summary:
      'Submit an open package, signed with the officer PIN: a kebele package to the woreda, or a woreda / zone package (every approved member together) to the next level'
  })
  @ApiOkResponse({ type: DemandPackageDto })
  submit(@Param('id') id: string, @Body() dto: SubmitPackageDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.review.submit(user, id, { pin: dto.pin, password: dto.password }, ctx);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermissions('woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: 'Decide on the members of a woreda / zone / region package: approve, return, partial approval, hold (woreda), dispute (zone), resume' })
  @ApiOkResponse({ type: PackageDecisionResultDto })
  decide(@Param('id') id: string, @Body() dto: PackageDecisionDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.review.decide(user, id, dto, ctx);
  }

  @Post(':id/adjustments')
  @RequirePermissions('woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: "Adjust a waiting member's quantities of one or more fertilizer types as one version (justification required; audited)" })
  @ApiOkResponse({ type: [PackageAdjustmentDto] })
  adjust(@Param('id') id: string, @Body() dto: CreatePackageAdjustmentDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.review.adjust(user, id, dto, ctx);
  }

  @Post(':id/comments')
  @RequirePermissions('kebele:review', 'woreda:review', 'zone:review', 'region:review')
  @ApiOperation({ summary: 'Comment on a package (@mentions notify the officers named)' })
  @ApiOkResponse({ type: PackageCommentDto })
  comment(@Param('id') id: string, @Body() dto: CreatePackageCommentDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.review.addComment(user, id, dto, ctx);
  }
}
