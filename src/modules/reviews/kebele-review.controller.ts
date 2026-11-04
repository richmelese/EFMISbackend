import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { AuthUser } from '../../common/types/auth-user';
import { KebeleReviewService } from './kebele-review.service';
import {
  ReviewDemandSubmissionDto,
  BulkReviewDemandDto,
  BulkReviewResponseDto,
  KebeleDemandMetricsDto,
  KebeleDemandMetricsQueryDto,
  ReopenDemandDto,
  ReopenDemandResultDto
} from './dto/kebele-review.dto';
import { DemandSubmissionResponseDto } from '../demand/dto/demand-submission-response.dto';

@ApiTags('Kebele Review (REQ-1.1-007)')
@ApiBearerAuth()
@Controller('reviews/kebele')
@RequirePermissions('kebele:review')
export class KebeleReviewController {
  constructor(private readonly reviewService: KebeleReviewService) {}

  @Get('queue')
  @ApiOperation({ summary: 'Kebele review queue: list pending seasonal submissions in officer scope' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto, isArray: true })
  queue(@CurrentUser() user: AuthUser, @Query('seasonId') seasonId?: string, @Query('adminUnitId') adminUnitId?: string) {
    return this.reviewService.queue(user, { seasonId, adminUnitId });
  }

  @Get('metrics')
  @ApiOperation({ summary: 'Real-time Kebele demand review KPI metrics (pending, approval rate %, avg SLA hours, anomalies)' })
  @ApiOkResponse({ type: KebeleDemandMetricsDto })
  getMetrics(@Query() query: KebeleDemandMetricsQueryDto, @CurrentUser() user: AuthUser) {
    return this.reviewService.getKebeleMetrics(user, query);
  }

  @Get('submissions/:id')
  @ApiOperation({ summary: 'Get single demand submission for review' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto })
  getSubmission(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.reviewService.get(user, id);
  }

  @Post('submissions/:id/review')
  @HttpCode(200)
  @ApiOperation({ summary: 'Review individual seasonal demand submission with line overrides and PIN signature' })
  @ApiOkResponse({ type: DemandSubmissionResponseDto })
  review(@Param('id') id: string, @Body() dto: ReviewDemandSubmissionDto, @CurrentUser() user: AuthUser) {
    return this.reviewService.review(user, id, dto);
  }

  @Post('submissions/bulk-review')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically review up to 100 seasonal demand submissions with a single PIN signature' })
  @ApiOkResponse({ type: BulkReviewResponseDto })
  bulkReview(@Body() dto: BulkReviewDemandDto, @CurrentUser() user: AuthUser) {
    return this.reviewService.bulkReview(user, dto);
  }

  @Post('submissions/reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reopen kebele-approved requests not yet submitted to the woreda, so the kebele can correct them' })
  @ApiOkResponse({ type: ReopenDemandResultDto })
  reopen(@Body() dto: ReopenDemandDto, @CurrentUser() user: AuthUser) {
    return this.reviewService.reopen(user, dto);
  }
}
