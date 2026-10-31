import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { assertUnitVisible } from '../../common/utils/scope';
import { HierarchyService } from '../admin-units/hierarchy.service';
import { ExternalService } from '../external/external.service';

/**
 * NSIS soil profile (REQ-1.3-002). Fayda, NRLAIS and ATI checks are made through POST /farmers/lookup and during
 * registration (FarmerVerificationService).
 */
@ApiTags('Identity verification (REQ-1.1-003)')
@ApiBearerAuth()
@Controller('integrations')
export class IdentityController {
  constructor(
    private readonly external: ExternalService,
    private readonly hierarchy: HierarchyService
  ) {}

  @Get('nsis/:regionId')
  @RequirePermissions('region:analyze', 'farmers:read')
  @ApiOperation({ summary: 'NSIS soil profile of a region (cached)' })
  async nsis(@Param('regionId') regionId: string, @CurrentUser() user: AuthUser) {
    const region = await this.hierarchy.unitRef('REGION', regionId);
    if (region) assertUnitVisible(user, region, 'region');
    const p = await this.external.nsisProfile(regionId);
    if (!p) throw Errors.notFound('NSIS profile');
    return p;
  }
}
