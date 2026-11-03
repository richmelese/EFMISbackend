import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../../common/decorators';
import { AuthUser, RequestContext } from '../../../common/types/auth-user';
import { DemandPackagesService } from './demand-packages.service';
import { CurrentKebelePackageQueryDto, DemandPackageDto, SubmitPackageDto } from './dto/demand-package.dto';

@ApiTags('Demand Packages (REQ-1.2-001, REQ-1.2-003)')
@ApiBearerAuth()
@Controller('reviews/packages')
export class DemandPackagesController {
  constructor(private readonly packages: DemandPackagesService) {}

  @Get('kebele/current')
  @RequirePermissions('kebele:review', 'woreda:review', 'zone:review')
  @ApiOperation({
    summary: "A kebele's demand package for a season: the open one with the approved requests it would submit, or the latest revision"
  })
  @ApiOkResponse({ type: DemandPackageDto })
  current(@Query() query: CurrentKebelePackageQueryDto, @CurrentUser() user: AuthUser) {
    return this.packages.current(user, query);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions('kebele:review')
  @ApiOperation({ summary: 'Submit an open kebele package to the woreda, signed with the officer PIN' })
  @ApiOkResponse({ type: DemandPackageDto })
  submit(@Param('id') id: string, @Body() dto: SubmitPackageDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.packages.submit(user, id, dto.pin, ctx);
  }
}
