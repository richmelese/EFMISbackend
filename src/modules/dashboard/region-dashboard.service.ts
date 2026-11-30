import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { stamp } from '../../common/utils/helpers';
import { ownUnit } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { RegionalSubmission } from '../regional/entities/regional-submission.entity';
import { DemandPackage } from '../reviews/packages/entities/demand-package.entity';
import { Season } from '../seasons/entities/season.entity';
import { DashboardService } from './dashboard.service';
import { buildAreaPackageDashboard } from './area-package-dashboard';

export type ZoneState = 'NOT_SUBMITTED' | 'SUBMITTED' | 'HELD' | 'RETURNED' | 'APPROVED';

@Injectable()
export class RegionDashboardService {
  constructor(
    @InjectRepository(DemandPackage) private readonly packages: Repository<DemandPackage>,
    @InjectRepository(Season) private readonly seasons: Repository<Season>,
    @InjectRepository(RegionalSubmission) private readonly submissions: Repository<RegionalSubmission>,
    private readonly adminUnits: AdminUnitsService,
    private readonly dashboard: DashboardService
  ) {}

  /** The regional officer's own area: the zone packages sent to the region and the region's submission to MoA. */
  async forOfficer(u: AuthUser) {
    const res = await buildAreaPackageDashboard(
      u,
      { parentType: 'REGION', childType: 'ZONE' },
      { packages: this.packages, seasons: this.seasons, adminUnits: this.adminUnits, dashboard: this.dashboard }
    );

    const regionId = ownUnit(u);
    let ownSubmission: {
      id: string;
      status: string;
      revision: number;
      submittedAt: string | null;
      approvedPackages: number;
      waitingPackages: number;
      approvedQtl: number;
      canSubmit: boolean;
    } | null = null;

    if (regionId && res.season) {
      const latest = await this.submissions.findOne({
        where: { regionId, seasonId: res.season.id },
        order: { version: 'DESC' }
      });
      const approved = res.progress.items.filter((z) => z.state === 'APPROVED');
      const waitingCount = res.progress.items.filter((z) => z.state === 'SUBMITTED' || z.state === 'HELD').length;
      const approvedQtl = Math.round(approved.reduce((s, z) => s + z.quantityQtl, 0) * 100) / 100;
      const sentAt = latest ? (latest.acknowledgedAt ?? latest.receivedAt ?? latest.createdAt) : null;
      ownSubmission = {
        id: latest?.id ?? '',
        status: latest?.status ?? (approved.length ? 'OPEN' : 'NOT_STARTED'),
        revision: latest?.version ?? 1,
        submittedAt: stamp(sentAt),
        approvedPackages: approved.length,
        waitingPackages: waitingCount,
        approvedQtl,
        canSubmit: (!latest || latest.status === 'DRAFT' || latest.status === 'RETURNED') && approved.length > 0 && waitingCount === 0
      };
    }

    return {
      user: { name: u.name },
      region: res.areaName,
      season: res.season,
      queue: res.queue,
      zoneProgress: res.progress,
      awaiting: res.awaiting.map(({ unitName, ...rest }) => ({ ...rest, zoneName: unitName })),
      demand: res.demand,
      recentAdjustments: res.recentAdjustments.map(({ unitName, ...rest }) => ({ ...rest, zoneName: unitName })),
      package: ownSubmission,
      deadlines: res.deadlines,
      lastUpdated: res.lastUpdated
    };
  }
}
