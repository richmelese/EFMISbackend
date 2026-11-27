import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UploadedFile, UseInterceptors, Version } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { ImportAdminUnitsDto } from '../admin-units/dto/admin-unit.dto';
import { AgronomyService } from './agronomy.service';
import { CropBody, FertilizerBody, FertilizerCreateBody } from './dto/agronomy.dto';
import type { Crop } from './entities/crop.entity';

const SOIL_MAX_BYTES = 256 * 1024;
const viewCrop = (c: Crop) => ({
  id: c.id, name: c.name, nameAm: c.nameAm, nameOm: c.nameOm, isLegume: c.isLegume, nitrogenCreditPct: c.nitrogenCreditPct, active: c.active, sort: c.sort, rates: c.rates, maxRates: c.maxRates
});

@ApiTags('Agronomy')
@ApiBearerAuth()
@Controller('agronomy')
export class AgronomyController {
  constructor(private readonly agronomy: AgronomyService) {}

  @Version('1')
  @Get('crops')
  @ApiOperation({ summary: 'Crops (active only unless all=true)' })
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'object', additionalProperties: true } } })
  async crops(@Query('all') all?: string) {
    return (await this.agronomy.listCrops(all === 'true')).map(viewCrop);
  }

  @Version('1')
  @Post('crops')
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Add a crop (audited)' })
  async createCrop(@Body() dto: CropBody, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return viewCrop(await this.agronomy.createCrop(user, dto, ctx));
  }

  @Version('1')
  @Patch('crops/:id')
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Edit, deactivate or reactivate a crop (audited)' })
  async updateCrop(@Param('id') id: string, @Body() dto: CropBody, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return viewCrop(await this.agronomy.updateCrop(user, id, dto, ctx));
  }

  @Version('1')
  @Get('fertilizers')
  @ApiOperation({ summary: 'Fertilizer types (active only unless all=true)' })
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'object', additionalProperties: true } } })
  fertilizers(@Query('all') all?: string) {
    return this.agronomy.listFertilizers(all === 'true');
  }

  @Version('1')
  @Post('fertilizers')
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Add a fertilizer type (audited)' })
  createFertilizer(@Body() dto: FertilizerCreateBody, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.agronomy.createFertilizer(user, dto, ctx);
  }

  @Version('1')
  @Patch('fertilizers/:code')
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Edit, deactivate or reactivate a fertilizer type (NPSB and UREA cannot be switched off)' })
  updateFertilizer(@Param('code') code: string, @Body() dto: FertilizerBody, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.agronomy.updateFertilizer(user, code.toUpperCase(), dto, ctx);
  }

  @Version('1')
  @Get('soil')
  @ApiOperation({ summary: 'Units that have their own soil profile' })
  soilList() {
    return this.agronomy.soilList();
  }

  @Version('1')
  @Get('soil/:unitId')
  @ApiOperation({ summary: 'A unit soil profile and the one that applies to it (own, inherited or default)' })
  soilGet(@Param('unitId') unitId: string, @CurrentUser() user: AuthUser) {
    return this.agronomy.soilGet(user, unitId);
  }

  @Version('1')
  @Post('soil/:unitId')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: SOIL_MAX_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary', description: 'Soil profile JSON' }, dryRun: { type: 'string', enum: ['true', 'false'], default: 'true' } }
    }
  })
  @ApiOperation({ summary: 'Upload or replace a unit soil profile (dry run by default; audited)' })
  soilUpload(
    @Param('unitId') unitId: string,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Body() dto: ImportAdminUnitsDto,
    @CurrentUser() user: AuthUser,
    @ReqCtx() ctx: RequestContext
  ) {
    if (!file?.buffer?.length) throw Errors.badRequest('Attach the JSON file as "file"');
    return this.agronomy.soilUpload(user, unitId, file.buffer.toString('utf8'), dto.dryRun !== 'false', ctx);
  }

  @Version('1')
  @Delete('soil/:unitId')
  @HttpCode(200)
  @RequirePermissions('units:manage')
  @ApiOperation({ summary: 'Remove a unit own soil profile (it then inherits from above; audited)' })
  soilRemove(@Param('unitId') unitId: string, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    return this.agronomy.soilRemove(user, unitId, ctx);
  }
}
