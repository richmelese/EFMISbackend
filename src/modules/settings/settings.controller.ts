import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { IsDefined, IsString, MinLength } from 'class-validator';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from './settings.service';
import { SeasonsService } from '../seasons/seasons.service';

class UpdateSettingDto {
  @IsDefined() value: any;
  @IsString() @MinLength(5) justification: string;
}

const EDITABLE = [
  'anomalyThresholdPct',
  'kebeleEscalationDays',
  'quotaRequestDeadline',
  'systemMetadata',
  'maxFarmSizeHa',
  'procurementWindows',
  'logisticsThresholds',
  'quotaWeights'
];

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly seasons: SeasonsService,
    @InjectDataSource() private readonly ds: DataSource
  ) {}

  @Get()
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'All runtime settings' })
  all() {
    return this.settings.all();
  }

  @Put(':key')
  @RequirePermissions('settings:manage')
  @ApiOperation({ summary: 'Update a configurable threshold (audited, justification required)' })
  async update(@Param('key') key: string, @Body() dto: UpdateSettingDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext) {
    if (!EDITABLE.includes(key)) throw Errors.badRequest(`Editable settings: ${EDITABLE.join(', ')}`);
    if (key === 'procurementWindows') {
      const arr = dto.value;
      if (!Array.isArray(arr) || arr.length !== 3 || arr.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0)) {
        throw Errors.unprocessable('procurementWindows must be an array of 3 non-negative numbers');
      }
      const sum = Math.round(arr.reduce((s, n) => s + n, 0) * 100) / 100;
      if (Math.abs(sum - 100) > 0.01) {
        throw Errors.unprocessable(`procurementWindows percentages must sum to 100 (got ${sum})`);
      }
    }
    if (key === 'quotaWeights') {
      const w = dto.value;
      const vals = w && typeof w === 'object' ? [w.historical, w.soilIndex, w.arrearsPenalty] : [];
      if (vals.length !== 3 || vals.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0)) {
        throw Errors.unprocessable('quotaWeights must contain non-negative numbers for historical, soilIndex, and arrearsPenalty');
      }
      const sum = Math.round(vals.reduce((s, n) => s + n, 0) * 100) / 100;
      if (Math.abs(sum - 100) > 0.01) {
        throw Errors.unprocessable(`quotaWeights percentages must sum to 100 (got ${sum})`);
      }
    }
    const old = await this.settings.get(key);
    const value = key === 'systemMetadata' ? { ...(old || {}), ...dto.value } : dto.value;
    await this.ds.transaction(async m => {
      if (key === 'systemMetadata' && value.currentSeason && value.currentSeason !== old?.currentSeason) {
        await this.seasons.makeCurrent(value.currentSeason, m);
      }
      await this.settings.set(key, value, user.name, m);
      await this.audit.record(user, 'SYSTEM_CONFIGURATION_CHANGED', key, { old, new: value, reason: dto.justification }, ctx, m);
    });
    return { key, value };
  }
}
