import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { DemandPackage } from '../reviews/packages/entities/demand-package.entity';
import { Season } from '../seasons/entities/season.entity';
import { DashboardService } from './dashboard.service';
import { buildAreaPackageDashboard, type ChildUnitState } from './area-package-dashboard';

export type KebeleState = ChildUnitState;

@Injectable()
export class WoredaDashboardService {
  constructor(
    @InjectRepository(DemandPackage) private readonly packages: Repository<DemandPackage>,
    @InjectRepository(Season) private readonly seasons: Repository<Season>,
    private readonly adminUnits: AdminUnitsService,
    private readonly dashboard: DashboardService
  ) {}

  /** The woreda officer's own area: the kebele packages sent to the woreda and the woreda's own package. */
  async forOfficer(u: AuthUser) {
    const res = await buildAreaPackageDashboard(
      u,
      { parentType: 'WOREDA', childType: 'KEBELE' },
      { packages: this.packages, seasons: this.seasons, adminUnits: this.adminUnits, dashboard: this.dashboard }
    );
    return {
      user: { name: u.name },
      woreda: res.areaName,
      season: res.season,
      queue: res.queue,
      kebeleProgress: res.progress,
      awaiting: res.awaiting.map(({ unitName, ...rest }) => ({ ...rest, kebeleName: unitName })),
      demand: res.demand,
      recentAdjustments: res.recentAdjustments.map(({ unitName, ...rest }) => ({ ...rest, kebeleName: unitName })),
      package: res.package,
      deadlines: res.deadlines,
      lastUpdated: res.lastUpdated
    };
  }
}
