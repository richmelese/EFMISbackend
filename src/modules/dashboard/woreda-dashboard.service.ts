import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { nowStamp, stamp } from '../../common/utils/helpers';
import { isNational, ownUnit, scopeCondition } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { seasonTimeline } from '../demand/season-timeline';
import { DemandPackage, DemandPackageAdjustment } from '../reviews/packages/entities/demand-package.entity';
import { Season } from '../seasons/entities/season.entity';
import { DashboardService } from './dashboard.service';

const HOUR = 3_600_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** The registration form's name for a type is NPS_B; the dashboards show NPSB. */
const typeName = (t: string) => (t === 'NPS_B' ? 'NPSB' : t);
const LARGE_PCT = 10;

/** A returned package that a newer one replaced is no longer open business (same rule as the review queue). */
const NOT_SUPERSEDED = `NOT (p.status = 'RETURNED' AND EXISTS (SELECT 1 FROM demand_packages nx WHERE nx.admin_unit_id = p.admin_unit_id
  AND nx.season_id = p.season_id AND nx.revision > p.revision AND nx.status <> 'OPEN'))`;

export type KebeleState = 'NOT_SUBMITTED' | 'SUBMITTED' | 'HELD' | 'RETURNED' | 'APPROVED';
/** Which state describes a kebele that has several live packages: the one that needs the officer most wins. */
const PRIORITY: KebeleState[] = ['SUBMITTED', 'HELD', 'RETURNED', 'APPROVED', 'NOT_SUBMITTED'];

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
    const season = await this.seasons.findOneBy({ isCurrent: true });
    const timeline = season ? seasonTimeline({ id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn }, new Date()) : null;
    const unitId = ownUnit(u);
    const unitRow = unitId ? await this.adminUnits.byId(unitId).catch(() => null) : null;
    const woreda = unitRow?.type === 'WOREDA' ? unitRow : null;
    const scope = scopeCondition(u, 'p', 'adminUnitId');

    // ---- every kebele of the woreda, so a kebele that has sent nothing still shows up
    const kebeles: Array<{ id: string; name: string }> = woreda
      ? await this.packages.manager.query(
          `SELECT k.id, k.name FROM admin_units k WHERE k.type = 'KEBELE' AND k.active = true AND k.path <@ (SELECT w.path FROM admin_units w WHERE w.id = $1) ORDER BY k.name`,
          [woreda.id]
        )
      : [];

    // ---- the live kebele packages of the season in this area, with their lines
    const live = season
      ? await this.packages
          .createQueryBuilder('p')
          .innerJoinAndSelect('p.adminUnit', 'u')
          .leftJoinAndSelect('p.lines', 'l')
          .where(`p.unitType = 'KEBELE' AND p.seasonId = :seasonId`, { seasonId: season.id })
          .andWhere(`p.status <> 'OPEN'`)
          .andWhere(NOT_SUPERSEDED)
          .andWhere(scope.sql, scope.params)
          .orderBy('p.submittedAt', 'ASC')
          .getMany()
      : [];
    const finalOf = (p: DemandPackage) => round2((p.lines ?? []).reduce((s, l) => s + Number(l.finalQtl), 0));
    const now = Date.now();
    const statusCounts = (status: string) => live.filter((p) => p.status === status).length;
    const waiting = live.filter((p) => p.status === 'SUBMITTED');
    const oldest = waiting.find((p) => p.submittedAt)?.submittedAt;

    const decided = live.filter((p) => p.status === 'APPROVED' && p.submittedAt && p.decidedAt);
    const avgApprovalHours = decided.length ? round1(decided.reduce((s, p) => s + (new Date(p.decidedAt!).getTime() - new Date(p.submittedAt!).getTime()) / HOUR, 0) / decided.length) : null;

    // ---- progress per kebele
    const byKebele = new Map<string, DemandPackage[]>();
    for (const p of live) byKebele.set(p.adminUnitId, [...(byKebele.get(p.adminUnitId) ?? []), p]);
    const kebeleList = (kebeles.length ? kebeles : [...new Map(live.map((p) => [p.adminUnitId, { id: p.adminUnitId, name: p.adminUnit?.name ?? p.adminUnitId }])).values()]).map((k) => {
      const pkgs = byKebele.get(k.id) ?? [];
      const states = new Set<KebeleState>(pkgs.map((p) => (p.status === 'SUBMITTED' ? 'SUBMITTED' : p.status === 'HELD' || p.status === 'DISPUTED' ? 'HELD' : p.status === 'RETURNED' ? 'RETURNED' : 'APPROVED')));
      const state: KebeleState = PRIORITY.find((s) => states.has(s)) ?? 'NOT_SUBMITTED';
      const target = pkgs.find((p) => p.status === state) ?? pkgs[pkgs.length - 1];
      return {
        id: k.id,
        name: k.name,
        state,
        packageId: target?.id ?? null,
        revision: target?.revision ?? null,
        farmers: pkgs.reduce((s, p) => s + p.memberCount, 0),
        quantityQtl: round2(pkgs.filter((p) => p.status !== 'RETURNED').reduce((s, p) => s + finalOf(p), 0))
      };
    });

    // ---- demand of the season in the packages that are not returned: approved by the kebeles vs. final after adjustments
    const demandMap = new Map<string, { type: string; approvedQtl: number; finalQtl: number }>();
    for (const p of live.filter((x) => x.status !== 'RETURNED')) {
      for (const l of p.lines ?? []) {
        const type = typeName(l.fertilizerType);
        const row = demandMap.get(type) ?? { type, approvedQtl: 0, finalQtl: 0 };
        row.approvedQtl += Number(l.approvedQtl);
        row.finalQtl += Number(l.finalQtl);
        demandMap.set(type, row);
      }
    }
    const byFertilizer = [...demandMap.values()].sort((a, b) => a.type.localeCompare(b.type)).map((r) => ({ type: r.type, approvedQtl: round2(r.approvedQtl), finalQtl: round2(r.finalQtl) }));

    // ---- adjustments the woreda made this season
    const adjustments = season
      ? await this.packages.manager
          .getRepository(DemandPackageAdjustment)
          .createQueryBuilder('a')
          .innerJoin(DemandPackage, 'p', 'p.id = a.memberPackageId')
          .where(`p.unitType = 'KEBELE' AND p.seasonId = :seasonId`, { seasonId: season.id })
          .andWhere(scope.sql, scope.params)
          .orderBy('a.id', 'DESC')
          .getMany()
      : [];
    const isLarge = (a: DemandPackageAdjustment) => (a.changePct === null ? Number(a.toQtl) > 0 : Math.abs(Number(a.changePct)) > LARGE_PCT);
    const names = new Map(kebeleList.map((k) => [k.id, k.name]));
    const unitOfPackage = new Map(live.map((p) => [p.id, p.adminUnitId]));

    // ---- the woreda's own package for the season (collects the approved kebele packages, then goes to the zone)
    let own: {
      id: string;
      status: string;
      revision: number;
      submittedAt: string | null;
      approvedPackages: number;
      waitingPackages: number;
      approvedQtl: number;
      canSubmit: boolean;
    } | null = null;
    if (woreda && season) {
      const latest = await this.packages.findOne({ where: { adminUnitId: woreda.id, seasonId: season.id }, order: { revision: 'DESC' } });
      const approved = live.filter((p) => p.status === 'APPROVED');
      const unresolved = live.filter((p) => ['SUBMITTED', 'HELD', 'DISPUTED'].includes(p.status)).length;
      own = {
        id: latest?.id ?? '',
        status: latest?.status ?? (approved.length ? 'OPEN' : 'NOT_STARTED'),
        revision: latest?.revision ?? 1,
        submittedAt: stamp(latest?.submittedAt ?? null),
        approvedPackages: approved.length,
        waitingPackages: unresolved,
        approvedQtl: round2(approved.reduce((s, p) => s + finalOf(p), 0)),
        canSubmit: (!latest || latest.status === 'OPEN') && approved.length > 0 && unresolved === 0
      };
    }

    const submittedKebeles = kebeleList.filter((k) => k.state !== 'NOT_SUBMITTED').length;
    return {
      user: { name: u.name },
      woreda: woreda?.name ?? (isNational(u) ? null : (unitRow?.name ?? null)),
      season: season
        ? { id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn, phase: timeline?.phase ?? null, dayOfSeason: timeline?.dayOfSeason ?? null, daysToEnd: timeline?.daysToEnd ?? null }
        : null,
      queue: {
        waiting: waiting.length,
        oldestWaitingDays: oldest ? Math.max(0, Math.floor((now - new Date(oldest).getTime()) / (24 * HOUR))) : 0,
        held: statusCounts('HELD') + statusCounts('DISPUTED'),
        returned: statusCounts('RETURNED'),
        approved: statusCounts('APPROVED'),
        avgApprovalHours,
        adjustments: adjustments.length,
        largeAdjustments: adjustments.filter(isLarge).length
      },
      kebeleProgress: { total: kebeleList.length, submitted: submittedKebeles, items: kebeleList },
      awaiting: waiting.slice(0, 6).map((p) => ({
        packageId: p.id,
        kebeleName: p.adminUnit?.name ?? p.adminUnitId,
        revision: p.revision,
        farmers: p.memberCount,
        quantityQtl: finalOf(p),
        submittedAt: stamp(p.submittedAt),
        waitingHours: p.submittedAt ? round1((now - new Date(p.submittedAt).getTime()) / HOUR) : null
      })),
      demand: {
        approvedQtl: round2(byFertilizer.reduce((s, r) => s + r.approvedQtl, 0)),
        finalQtl: round2(byFertilizer.reduce((s, r) => s + r.finalQtl, 0)),
        farmers: live.filter((p) => p.status !== 'RETURNED').reduce((s, p) => s + p.memberCount, 0),
        byFertilizer
      },
      recentAdjustments: adjustments.slice(0, 5).map((a) => ({
        id: a.id,
        kebeleName: names.get(unitOfPackage.get(a.memberPackageId) ?? '') ?? a.memberPackageId,
        fertilizerType: typeName(a.fertilizerType),
        fromQtl: Number(a.fromQtl),
        toQtl: Number(a.toQtl),
        changePct: a.changePct === null ? null : Number(a.changePct),
        authorName: a.authorName,
        createdAt: a.createdAt
      })),
      package: own,
      deadlines: await this.dashboard.upcomingDeadlines(u),
      lastUpdated: nowStamp()
    };
  }
}
