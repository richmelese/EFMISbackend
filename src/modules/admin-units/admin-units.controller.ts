import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UploadedFile, UseInterceptors, Version } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import {
  AdminUnitDetailDto,
  AdminUnitDto,
  AdminUnitTreeDto,
  CreateAdminUnitDto,
  DeactivateAdminUnitDto,
  ImportAdminUnitsDto,
  ImportResultDto,
  MoveAdminUnitDto,
  MyBoundaryDto,
  UpdateAdminUnitDto
} from './dto/admin-unit.dto';
import { AdminUnitsService } from './admin-units.service';
import { UnitManagementService } from './unit-management.service';
import { BoundaryUploadResult, UnitBoundariesService, UnitBoundaryInfo } from './unit-boundaries.service';

const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
const BOUNDARY_MAX_BYTES = 15 * 1024 * 1024;

@ApiTags('Admin units (REQ-1.7-001)')
@ApiBearerAuth()
@Controller('admin-units')
export class AdminUnitsController {
  constructor(
    private readonly units: AdminUnitsService,
    private readonly management: UnitManagementService,
    private readonly boundaries: UnitBoundariesService
  ) {}

  @Version('1')
  @Get('tree')
  @ApiOperation({ summary: "The user's unit subtree (the whole country for national roles)" })
  @ApiOkResponse({ type: AdminUnitTreeDto, isArray: true })
  tree(@CurrentUser() user: AuthUser): Promise<AdminUnitTreeDto[]> {
    return this.units.tree(user);
  }

  @Version('1')
  @Get('boundary/mine')
  @ApiOperation({ summary: "The outline the user's maps are limited to (their region; none for national roles)" })
  @ApiOkResponse({ type: MyBoundaryDto })
  myBoundary(@CurrentUser() user: AuthUser): Promise<MyBoundaryDto> {
    return this.units.myBoundary(user);
  }

  @Version('1')
  @Post()
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Create a unit under a parent of an allowed type (audited)' })
  @ApiCreatedResponse({ type: AdminUnitDto })
  create(@Body() dto: CreateAdminUnitDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<AdminUnitDto> {
    return this.management.create(user, dto, ctx);
  }

  @Version('1')
  @Post('import')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: IMPORT_MAX_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'CSV: type,name,parent[,id,code,name_am,name_om,sort] (REGION, UNION, PC, CITY_ADMIN, SPECIAL_WOREDA)' },
        dryRun: { type: 'string', enum: ['true', 'false'], default: 'true' }
      }
    }
  })
  @ApiOperation({ summary: 'Import unions, PCs, city administrations and special woredas from CSV (dry run by default; all-or-nothing)' })
  @ApiOkResponse({ type: ImportResultDto })
  import(
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() dto: ImportAdminUnitsDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ): Promise<ImportResultDto> {
    if (!file?.buffer?.length) throw Errors.badRequest('Attach the CSV file as "file"');
    return this.management.import(user, file.buffer.toString('utf8'), dto.dryRun !== 'false', ctx);
  }

  @Version('1')
  @Get(':id/boundary')
  @ApiOperation({ summary: "A unit's own outline and the closest outline above it" })
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  unitBoundary(@Param('id') id: string, @CurrentUser() user: AuthUser): Promise<UnitBoundaryInfo> {
    return this.boundaries.get(user, id);
  }

  @Version('1')
  @Post(':id/boundary')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: BOUNDARY_MAX_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'GeoJSON Polygon/MultiPolygon (or a one-feature collection), WGS84 longitude/latitude' },
        dryRun: { type: 'string', enum: ['true', 'false'], default: 'true' }
      }
    }
  })
  @ApiOperation({ summary: "Upload or replace a unit's outline (dry run by default; audited)" })
  @ApiOkResponse({ schema: { type: 'object', additionalProperties: true } })
  uploadBoundary(
    @Param('id') id: string,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() dto: ImportAdminUnitsDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ): Promise<BoundaryUploadResult> {
    if (!file?.buffer?.length) throw Errors.badRequest('Attach the GeoJSON file as "file"');
    return this.boundaries.upload(user, id, file.buffer.toString('utf8'), file.originalname, dto.dryRun !== 'false', ctx);
  }

  @Version('1')
  @Delete(':id/boundary')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: "Remove a unit's own outline (it then uses the closest one above it; audited)" })
  @ApiOkResponse({ schema: { type: 'object', properties: { id: { type: 'string' }, removed: { type: 'boolean' } } } })
  removeBoundary(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<{ id: string; removed: boolean }> {
    return this.boundaries.remove(user, id, ctx);
  }

  @Version('1')
  @Get(':id')
  @ApiOperation({ summary: 'One unit with its ancestors (inside or above the user unit)' })
  @ApiOkResponse({ type: AdminUnitDetailDto })
  detail(@Param('id') id: string, @CurrentUser() user: AuthUser): Promise<AdminUnitDetailDto> {
    return this.units.detail(user, id);
  }

  @Version('1')
  @Patch(':id')
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Edit names, code or order (audited old/new)' })
  @ApiOkResponse({ type: AdminUnitDto })
  update(@Param('id') id: string, @Body() dto: UpdateAdminUnitDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<AdminUnitDto> {
    return this.management.update(user, id, dto, ctx);
  }

  @Version('1')
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Deactivate a unit with no active child units or users (reason required)' })
  @ApiOkResponse({ type: AdminUnitDto })
  deactivate(@Param('id') id: string, @Body() dto: DeactivateAdminUnitDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<AdminUnitDto> {
    return this.management.deactivate(user, id, dto.reason, ctx);
  }

  @Version('1')
  @Delete(':id')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Permanently delete a deactivated unit and everything beneath it (refused while users or records reference any of them; audited)' })
  @ApiOkResponse({ schema: { type: 'object', properties: { id: { type: 'string' }, deleted: { type: 'boolean' } } } })
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<{ id: string; deleted: true }> {
    return this.management.remove(user, id, ctx);
  }

  @Version('1')
  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Reactivate a unit (its parent must be active)' })
  @ApiOkResponse({ type: AdminUnitDto })
  reactivate(@Param('id') id: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<AdminUnitDto> {
    return this.management.reactivate(user, id, ctx);
  }

  @Version('1')
  @Post(':id/move')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Move a unit and its subtree under another parent (refused while records keep its old legacy chain)' })
  @ApiOkResponse({ type: AdminUnitDto })
  move(@Param('id') id: string, @Body() dto: MoveAdminUnitDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext): Promise<AdminUnitDto> {
    return this.management.move(user, id, dto.parentId, ctx);
  }

  @Version('1')
  @Get(':id/children')
  @ApiOperation({ summary: 'Direct children of a unit inside the user unit' })
  @ApiOkResponse({ type: AdminUnitDto, isArray: true })
  children(@Param('id') id: string, @CurrentUser() user: AuthUser): Promise<AdminUnitDto[]> {
    return this.units.childrenFor(user, id);
  }
}
