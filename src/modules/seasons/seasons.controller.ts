import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Version } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { ActivateSeasonDto, CreateSeasonDto, HoldSeasonDto, SeasonActionDto, SeasonDto, UpdateSeasonDto } from './dto/season.dto';
import { SeasonsService } from './seasons.service';

@ApiTags('Seasons')
@ApiBearerAuth()
@Controller('seasons')
export class SeasonsController {
  constructor(private readonly seasons: SeasonsService) {}

  @Version('1')
  @Get()
  @ApiOperation({ summary: 'All seasons, newest first, with live days-remaining metrics' })
  @ApiOkResponse({ type: SeasonDto, isArray: true })
  list(): Promise<SeasonDto[]> {
    return this.seasons.listDtos();
  }

  @Version('1')
  @Get('current')
  @ApiOperation({ summary: 'The current season (default for new records)' })
  @ApiOkResponse({ type: SeasonDto })
  async current(): Promise<SeasonDto> {
    const s = await this.seasons.current();
    if (!s) throw Errors.notFound('No current season is configured');
    return this.seasons.dtoById(s.id);
  }

  @Version('1')
  @Get(':id')
  @ApiOperation({ summary: 'One season' })
  @ApiOkResponse({ type: SeasonDto })
  byId(@Param('id') id: string): Promise<SeasonDto> {
    return this.seasons.dtoById(id);
  }

  @Version('1')
  @Post()
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Create a new planting season in PLANNING state (audited)' })
  @ApiOkResponse({ type: SeasonDto })
  create(@Body() dto: CreateSeasonDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<SeasonDto> {
    return this.seasons.create(user, dto, ctx);
  }

  @Version('1')
  @Patch(':id')
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Edit season name or extend/adjust dates (audited)' })
  @ApiOkResponse({ type: SeasonDto })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSeasonDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ): Promise<SeasonDto> {
    return this.seasons.update(user, id, dto, ctx);
  }

  @Version('1')
  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Switch active current season (OPEN) and optionally close the outgoing season (audited)' })
  @ApiOkResponse({ type: SeasonDto })
  activate(
    @Param('id') id: string,
    @Body() dto: ActivateSeasonDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ): Promise<SeasonDto> {
    return this.seasons.activate(user, id, dto, ctx);
  }

  @Version('1')
  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Put a season on hold (pauses new demand capture; audited)' })
  @ApiOkResponse({ type: SeasonDto })
  hold(@Param('id') id: string, @Body() dto: HoldSeasonDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<SeasonDto> {
    return this.seasons.hold(user, id, dto.reason, ctx);
  }

  @Version('1')
  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Resume an ON_HOLD or CLOSED season back to OPEN (audited)' })
  @ApiOkResponse({ type: SeasonDto })
  resume(
    @Param('id') id: string,
    @Body() dto: SeasonActionDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ): Promise<SeasonDto> {
    return this.seasons.resume(user, id, dto.justification, ctx);
  }

  @Version('1')
  @Post(':id/close')
  @HttpCode(200)
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Close a non-current season (locks demand submissions; audited)' })
  @ApiOkResponse({ type: SeasonDto })
  close(@Param('id') id: string, @Body() dto: SeasonActionDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<SeasonDto> {
    return this.seasons.close(user, id, dto.justification, ctx);
  }

  @Version('1')
  @Delete(':id')
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Delete an unused PLANNING season (audited)' })
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.seasons.remove(user, id, ctx);
  }
}
