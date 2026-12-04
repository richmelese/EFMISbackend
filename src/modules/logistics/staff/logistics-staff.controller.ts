import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../../common/decorators';
import { AuthUser, RequestContext } from '../../../common/types/auth-user';
import { ReasonDto, ResetPasswordDto } from '../../users/dto/user.dto';
import { CreateStaffDto, ListStaffQueryDto, UpdateStaffDto } from './dto/staff.dto';
import { LogisticsStaffService } from './logistics-staff.service';

@ApiTags('Logistics · Staff')
@ApiBearerAuth()
@Controller({ path: 'logistics/staff', version: '1' })
@RequirePermissions('logistics:users:manage')
export class LogisticsStaffController {
  constructor(private readonly staff: LogisticsStaffService) {}

  @Get()
  @ApiOperation({ summary: 'List logistics staff accounts (DISPATCHER, FLEET_MANAGER, WAREHOUSE_OPERATOR, DRIVER) with warehouse / linked driver' })
  list(@Query() q: ListStaffQueryDto) {
    return this.staff.list(q);
  }

  @Post()
  @ApiOperation({ summary: 'Create a logistics staff account (403 for any other role). Temporary password returned once unless given.' })
  create(@Body() dto: CreateStaffDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.staff.create(dto, user, ctx);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a logistics staff account (checks both the current and the requested role)' })
  update(@Param('id') id: string, @Body() dto: UpdateStaffDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.staff.update(id, dto, user, ctx);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deactivate (reason required); signs the user out everywhere' })
  deactivate(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.staff.deactivate(id, dto.reason, user, ctx);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reactivate a deactivated staff account' })
  reactivate(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.staff.reactivate(id, user, ctx);
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Issue a temporary password (must change at next sign-in)' })
  resetPassword(@Param('id') id: string, @Body() dto: ResetPasswordDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.staff.resetPassword(id, dto.temporaryPassword, user, ctx);
  }
}
