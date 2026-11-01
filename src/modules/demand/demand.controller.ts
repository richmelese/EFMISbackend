import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { AuthUser } from '../../common/types/auth-user';
import { paginate } from '../../common/utils/helpers';
import { DemandService } from './demand.service';
import { DemandEscalationService } from './demand-escalation.service';
import { CreateDemandSubmissionDto } from './dto/create-demand-submission.dto';
import { UpdateDemandSubmissionDto } from './dto/update-demand-submission.dto';
import { CloneDemandSubmissionDto } from './dto/clone-demand-submission.dto';
import { ReviewDemandSubmissionDto } from './dto/review-demand-submission.dto';
import { BulkReviewDemandDto, BulkReviewResponseDto } from './dto/bulk-review-demand.dto';
import { KebeleDemandMetricsDto, KebeleDemandMetricsQueryDto } from './dto/kebele-demand-metrics.dto';
import {
  DemandSubmissionResponseDto,
  ListDemandSubmissionsQueryDto
} from './dto/demand-submission-response.dto';
import { AgronomicRecommendationDto } from './dto/recommendation-response.dto';

@ApiTags('Seasonal Demand (REQ-1.1, REQ-1.2)')
@ApiBearerAuth()
@Controller('demand')
export class DemandController {
  constructor(
    private readonly demand: DemandService,
    private readonly escalations: DemandEscalationService
  ) {}

  @Post('escalations/process')
  @HttpCode(200)
  @RequirePermissions('kebele:review')
  @ApiOperation({ summary: 'Trigger processing of seasonal demand SLA escalation rules across pending reviews' })
  async processEscalations() {
    return this.escalations.processEscalations();
  }

  @Get('submissions')
  @RequirePermissions('farmers:read')
  @ApiOperation({ summary: 'List seasonal demand submissions scoped by user administrative unit and active season' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto, isArray: true })
  async list(
    @Query() query: ListDemandSubmissionsQueryDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ) {
    const items = await this.demand.list(user, query);
    return paginate(req, res, items);
  }

  @Get('recommendations/:farmerId')
  @RequirePermissions('farmers:read')
  @ApiOperation({ summary: 'Calculate agronomic fertilizer recommendation and holding size for a farmer' })
  @ApiOkResponse({ type: AgronomicRecommendationDto })
  async getRecommendation(@Param('farmerId') farmerId: string, @CurrentUser() user: AuthUser) {
    return this.demand.getRecommendation(user, farmerId);
  }

  @Get('farmers/:farmerId/history')
  @RequirePermissions('farmers:read')
  @ApiOperation({ summary: 'Get multi-season demand history for a farmer' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto, isArray: true })
  async getHistoryByFarmer(@Param('farmerId') farmerId: string, @CurrentUser() user: AuthUser) {
    return this.demand.getHistoryByFarmer(user, farmerId);
  }

  @Get('submissions/:id')
  @RequirePermissions('farmers:read')
  @ApiOperation({ summary: 'Retrieve submission detail with lines, farmer profile, and farm size' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto })
  async get(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.demand.get(user, id);
  }

  @Post('submissions')
  @HttpCode(201)
  @RequirePermissions('farmers:create', 'farmers:update')
  @ApiOperation({ summary: 'Create or update a seasonal demand submission for a farmer' })
  @ApiCreatedResponse({ type: DemandSubmissionResponseDto })
  async createOrUpdate(@Body() dto: CreateDemandSubmissionDto, @CurrentUser() user: AuthUser) {
    return this.demand.createOrUpdate(user, dto);
  }

  @Post('submissions/clone')
  @HttpCode(201)
  @RequirePermissions('farmers:create', 'farmers:update')
  @ApiOperation({ summary: 'Clone farmer demand submission from previous season' })
  @ApiCreatedResponse({ type: DemandSubmissionResponseDto })
  async cloneSubmission(@Body() dto: CloneDemandSubmissionDto, @CurrentUser() user: AuthUser) {
    return this.demand.cloneFromPreviousSeason(user, dto);
  }

  @Patch('submissions/:id')
  @RequirePermissions('farmers:create', 'farmers:update')
  @ApiOperation({ summary: 'Update an existing seasonal demand submission' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateDemandSubmissionDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.demand.update(user, id, dto);
  }

  @Get('kebele/metrics')
  @RequirePermissions('farmers:read')
  @ApiOperation({ summary: 'Get Kebele demand review KPI metrics (pending, approved, SLA, anomaly count) (REQ-1.1-007)' })
  @ApiOkResponse({ type: KebeleDemandMetricsDto })
  async getKebeleMetrics(
    @Query() query: KebeleDemandMetricsQueryDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.demand.getKebeleMetrics(user, query);
  }

  @Post('submissions/bulk-review')
  @HttpCode(200)
  @RequirePermissions('kebele:review')
  @ApiOperation({ summary: 'Bulk review up to 100 seasonal demand submissions atomically with electronic signature (REQ-1.1-007)' })
  @ApiOkResponse({ type: BulkReviewResponseDto })
  async bulkReview(
    @Body() dto: BulkReviewDemandDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.demand.bulkReview(user, dto);
  }

  @Post('submissions/:id/review')
  @HttpCode(200)
  @RequirePermissions('kebele:review')
  @ApiOperation({ summary: 'Review and approve/partially approve/reject a seasonal demand submission (REQ-1.1-007)' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto })
  async review(
    @Param('id') id: string,
    @Body() dto: ReviewDemandSubmissionDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.demand.review(user, id, dto);
  }
}
