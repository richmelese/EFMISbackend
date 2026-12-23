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

/** Distinct farmers under each package, following child packages down to the kebele packages' farmer members. */
async function countFarmers(packages: Repository<DemandPackage>, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows: Array<{ root: string; farmers: number }> = await packages.manager.query(
    `WITH RECURSIVE tree(root, package_id) AS (
       SELECT id, id FROM demand_packages WHERE id = ANY($1)
       UNION
       SELECT t.root, m.child_package_id FROM tree t
       JOIN demand_package_members m ON m.package_id = t.package_id AND m.child_package_id IS NOT NULL
     )
     SELECT t.root, COUNT(DISTINCT m.farmer_id)::int AS farmers
     FROM tree t JOIN demand_package_members m ON m.package_id = t.package_id AND m.farmer_id IS NOT NULL
     GROUP BY t.root`,
    [ids]
  );
  return new Map(rows.map((r) => [r.root, Number(r.farmers)]));
}

export type ChildUnitState = 'NOT_SUBMITTED' | 'SUBMITTED' | 'HELD' | 'RETURNED' | 'APPROVED';
/** Which state describes a child unit that has several live packages: the one that needs the officer most wins. */
const PRIORITY: ChildUnitState[] = ['SUBMITTED', 'HELD', 'RETURNED', 'APPROVED', 'NOT_SUBMITTED'];

export interface AreaDashboardConfig {
  parentType: 'WOREDA' | 'ZONE' | 'REGION';
  childType: 'KEBELE' | 'WOREDA' | 'ZONE';
}

export interface AreaDashboardDeps {
  packages: Repository<DemandPackage>;
  seasons: Repository<Season>;
  adminUnits: AdminUnitsService;
  dashboard: DashboardService;
}

/**
 * Shared builder for the Woreda and Zone officer dashboards:
 * summarizes incoming child packages, child unit progress, seasonal fertilizer demand,
 * recent adjustments, and the officer's own outgoing package.
 */
export async function buildAreaPackageDashboard(u: AuthUser, cfg: AreaDashboardConfig, deps: AreaDashboardDeps) {
  const season = await deps.seasons.findOneBy({ isCurrent: true });
  const timeline = season
    ? seasonTimeline({ id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn, applicationEndsOn: season.applicationEndsOn }, new Date())
    : null;
  const unitId = ownUnit(u);
  const unitRow = unitId ? await deps.adminUnits.byId(unitId).catch(() => null) : null;
  const ownArea = unitRow?.type === cfg.parentType ? unitRow : null;
  const scope = scopeCondition(u, 'p', 'adminUnitId');

  // Every active child unit in this area, so a unit that has sent nothing still shows up
  const children: Array<{ id: string; name: string }> = ownArea
    ? await deps.packages.manager.query(
        `SELECT c.id, c.name FROM admin_units c WHERE c.type = $2 AND c.active = true AND c.path <@ (SELECT p.path FROM admin_units p WHERE p.id = $1) ORDER BY c.name`,
        [ownArea.id, cfg.childType]
      )
    : [];

  // Live child packages of the season in this area, with their lines
  const live = season
    ? await deps.packages
        .createQueryBuilder('p')
        .innerJoinAndSelect('p.adminUnit', 'u')
        .leftJoinAndSelect('p.lines', 'l')
        .where(`p.unitType = :childType AND p.seasonId = :seasonId`, { childType: cfg.childType, seasonId: season.id })
        .andWhere(`p.status <> 'OPEN'`)
        .andWhere(NOT_SUPERSEDED)
        .andWhere(scope.sql, scope.params)
        .orderBy('p.submittedAt', 'ASC')
        .getMany()
    : [];

  // memberCount counts direct members (child packages above kebele level), not farmers: walk down to the farmers instead
  const farmerCounts = await countFarmers(deps.packages, live.map((p) => p.id));
  const farmersOf = (p: DemandPackage) => farmerCounts.get(p.id) ?? 0;

  const finalOf = (p: DemandPackage) => round2((p.lines ?? []).reduce((s, l) => s + Number(l.finalQtl), 0));
  const now = Date.now();
  const statusCounts = (status: string) => live.filter((p) => p.status === status).length;
  const waiting = live.filter((p) => p.status === 'SUBMITTED');
  const oldest = waiting.find((p) => p.submittedAt)?.submittedAt;

  const decided = live.filter((p) => p.status === 'APPROVED' && p.submittedAt && p.decidedAt);
  const avgApprovalHours = decided.length
    ? round1(decided.reduce((s, p) => s + (new Date(p.decidedAt!).getTime() - new Date(p.submittedAt!).getTime()) / HOUR, 0) / decided.length)
    : null;

  // Progress per child unit
  const byChild = new Map<string, DemandPackage[]>();
  for (const p of live) byChild.set(p.adminUnitId, [...(byChild.get(p.adminUnitId) ?? []), p]);
  const childList = (
    children.length
      ? children
      : [...new Map(live.map((p) => [p.adminUnitId, { id: p.adminUnitId, name: p.adminUnit?.name ?? p.adminUnitId }])).values()]
  ).map((c) => {
    const pkgs = byChild.get(c.id) ?? [];
    const states = new Set<ChildUnitState>(
      pkgs.map((p) => (p.status === 'SUBMITTED' ? 'SUBMITTED' : p.status === 'HELD' || p.status === 'DISPUTED' ? 'HELD' : p.status === 'RETURNED' ? 'RETURNED' : 'APPROVED'))
    );
    const state: ChildUnitState = PRIORITY.find((s) => states.has(s)) ?? 'NOT_SUBMITTED';
    const target = pkgs.find((p) => p.status === state) ?? pkgs[pkgs.length - 1];
    return {
      id: c.id,
      name: c.name,
      state,
      packageId: target?.id ?? null,
      revision: target?.revision ?? null,
      farmers: pkgs.filter((p) => p.status !== 'RETURNED').reduce((s, p) => s + farmersOf(p), 0),
      quantityQtl: round2(pkgs.filter((p) => p.status !== 'RETURNED').reduce((s, p) => s + finalOf(p), 0))
    };
  });

  // Demand of the season in packages that are not returned: approved by child units vs. final after adjustments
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
  const byFertilizer = [...demandMap.values()]
    .sort((a, b) => a.type.localeCompare(b.type))
    .map((r) => ({ type: r.type, approvedQtl: round2(r.approvedQtl), finalQtl: round2(r.finalQtl) }));

  // Adjustments made at this level this season
  const adjustments = season
    ? await deps.packages.manager
        .getRepository(DemandPackageAdjustment)
        .createQueryBuilder('a')
        .innerJoin(DemandPackage, 'p', 'p.id = a.memberPackageId')
        .where(`p.unitType = :childType AND p.seasonId = :seasonId`, { childType: cfg.childType, seasonId: season.id })
        .andWhere(scope.sql, scope.params)
        .orderBy('a.id', 'DESC')
        .getMany()
    : [];
  const isLarge = (a: DemandPackageAdjustment) => (a.changePct === null ? Number(a.toQtl) > 0 : Math.abs(Number(a.changePct)) > LARGE_PCT);
  const names = new Map(childList.map((c) => [c.id, c.name]));
  const unitOfPackage = new Map(live.map((p) => [p.id, p.adminUnitId]));

  // This unit's own outgoing package for the season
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
  if (ownArea && season) {
    const latest = await deps.packages.findOne({ where: { adminUnitId: ownArea.id, seasonId: season.id }, order: { revision: 'DESC' } });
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

  const submittedCount = childList.filter((c) => c.state !== 'NOT_SUBMITTED').length;

  return {
    areaName: ownArea?.name ?? (isNational(u) ? null : (unitRow?.name ?? null)),
    season: season
      ? {
          id: season.id,
          name: season.name,
          type: season.type,
          startsOn: season.startsOn,
          endsOn: season.endsOn,
          phase: timeline?.phase ?? null,
          dayOfSeason: timeline?.dayOfSeason ?? null,
          daysToEnd: timeline?.daysToEnd ?? null
        }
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
    progress: { total: childList.length, submitted: submittedCount, items: childList },
    awaiting: waiting.slice(0, 6).map((p) => ({
      packageId: p.id,
      unitName: p.adminUnit?.name ?? p.adminUnitId,
      revision: p.revision,
      farmers: farmersOf(p),
      quantityQtl: finalOf(p),
      submittedAt: stamp(p.submittedAt),
      waitingHours: p.submittedAt ? round1((now - new Date(p.submittedAt).getTime()) / HOUR) : null
    })),
    demand: {
      approvedQtl: round2(byFertilizer.reduce((s, r) => s + r.approvedQtl, 0)),
      finalQtl: round2(byFertilizer.reduce((s, r) => s + r.finalQtl, 0)),
      farmers: live.filter((p) => p.status !== 'RETURNED').reduce((s, p) => s + farmersOf(p), 0),
      byFertilizer
    },
    recentAdjustments: adjustments.slice(0, 5).map((a) => ({
      id: a.id,
      unitName: names.get(unitOfPackage.get(a.memberPackageId) ?? '') ?? a.memberPackageId,
      fertilizerType: typeName(a.fertilizerType),
      fromQtl: Number(a.fromQtl),
      toQtl: Number(a.toQtl),
      changePct: a.changePct === null ? null : Number(a.changePct),
      authorName: a.authorName,
      createdAt: a.createdAt
    })),
    package: own,
    deadlines: await deps.dashboard.upcomingDeadlines(u),
    lastUpdated: nowStamp()
  };
}
