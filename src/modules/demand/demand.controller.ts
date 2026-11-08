import {
  Body,
  Controller,
  Delete,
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
  ApiQuery,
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
  @ApiQuery({ name: 'seasonId', required: false, description: 'Season id or name; defaults to the current season' })
  async getRecommendation(@Param('farmerId') farmerId: string, @CurrentUser() user: AuthUser, @Query('seasonId') seasonId?: string) {
    return this.demand.getRecommendation(user, farmerId, seasonId);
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

  @Delete('submissions/:id')
  @RequirePermissions('farmers:create', 'farmers:update')
  @ApiOperation({ summary: 'Delete a draft demand submission (never submitted)' })
  deleteDraft(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.demand.deleteDraft(user, id);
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
}
