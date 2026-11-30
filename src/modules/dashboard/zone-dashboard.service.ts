import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { DemandPackage } from '../reviews/packages/entities/demand-package.entity';
import { Season } from '../seasons/entities/season.entity';
import { DashboardService } from './dashboard.service';
import { buildAreaPackageDashboard } from './area-package-dashboard';

export type WoredaState = 'NOT_SUBMITTED' | 'SUBMITTED' | 'HELD' | 'RETURNED' | 'APPROVED';

@Injectable()
export class ZoneDashboardService {
  constructor(
    @InjectRepository(DemandPackage) private readonly packages: Repository<DemandPackage>,
    @InjectRepository(Season) private readonly seasons: Repository<Season>,
    private readonly adminUnits: AdminUnitsService,
    private readonly dashboard: DashboardService
  ) {}

  /** The zone officer's own area: the woreda packages sent to the zone and the zone's own package. */
  async forOfficer(u: AuthUser) {
    const res = await buildAreaPackageDashboard(
      u,
      { parentType: 'ZONE', childType: 'WOREDA' },
      { packages: this.packages, seasons: this.seasons, adminUnits: this.adminUnits, dashboard: this.dashboard }
    );
    return {
      user: { name: u.name },
      zone: res.areaName,
      season: res.season,
      queue: res.queue,
      woredaProgress: res.progress,
      awaiting: res.awaiting.map(({ unitName, ...rest }) => ({ ...rest, woredaName: unitName })),
      demand: res.demand,
      recentAdjustments: res.recentAdjustments.map(({ unitName, ...rest }) => ({ ...rest, woredaName: unitName })),
      package: res.package,
      deadlines: res.deadlines,
      lastUpdated: res.lastUpdated
    };
  }
}
