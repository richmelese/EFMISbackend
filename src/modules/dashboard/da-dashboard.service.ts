import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, SelectQueryBuilder } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { stamp } from '../../common/utils/helpers';
import { ownUnit, scopeCondition } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { DemandSubmission } from '../demand/entities/demand-submission.entity';
import { seasonTimeline } from '../demand/season-timeline';
import { approvalLevelSql } from '../farmers/approval-level';
import { Farm } from '../farmers/entities/farm.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { FarmerDocument } from '../farmers/entities/farmer-document.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Season } from '../seasons/entities/season.entity';
import { DashboardService } from './dashboard.service';

export interface AttentionItem {
  count: number;
  farmers: Array<{ id: string; name: string }>;
}

type FarmerQuery = SelectQueryBuilder<Farmer>;

/** Things a development agent should look at: each narrows a query of farmers `f`. */
const ATTENTION: Record<string, (qb: FarmerQuery) => FarmerQuery> = {
  flaggedAnomalies: (qb) =>
    qb.andWhere((q) => `EXISTS ${q.subQuery().select('1').from(FarmerDemand, 'd').where('d.farmerId = f.id').andWhere(`d.status = 'FLAGGED_ANOMALY'`).getQuery()}`),
  returnedForRevision: (qb) =>
    qb.andWhere(
      (q) =>
        `EXISTS ${q.subQuery().select('1').from(DemandSubmission, 'ds').innerJoin(Season, 's', 's.id = ds.seasonId AND s.isCurrent = true').where('ds.farmerId = f.id').andWhere(`ds.status IN ('REVISION_REQUESTED', 'PARTIALLY_APPROVED')`).getQuery()}`
    ),
  missingFayda: (qb) => qb.andWhere(`f.faydaStatus <> 'VERIFIED_ACTIVE'`),
  missingDocuments: (qb) =>
    qb.andWhere((q) => `NOT EXISTS ${q.subQuery().select('1').from(FarmerDocument, 'doc').where('doc.farmerId = f.id').andWhere(`doc.docType = 'PHOTO'`).andWhere(`doc.status = 'ACTIVE'`).getQuery()}`),
  unverifiedLand: (qb) =>
    qb.andWhere((q) => `EXISTS ${q.subQuery().select('1').from(Farm, 'fm').where('fm.farmerId = f.id').andWhere('fm.active = true').andWhere(`fm.landCertStatus <> 'VERIFIED'`).getQuery()}`)
};

const ZONE = 'Africa/Addis_Ababa';
const DAY = 86_400_000;
const dayInEthiopia = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(d); // YYYY-MM-DD
const round2 = (n: number) => Math.round(n * 100) / 100;

@Injectable()
export class DaDashboardService {
  constructor(
    @InjectRepository(Farmer) private readonly farmers: Repository<Farmer>,
    @InjectRepository(Farm) private readonly farms: Repository<Farm>,
    @InjectRepository(FarmerDemand) private readonly demands: Repository<FarmerDemand>,
    @InjectRepository(Season) private readonly seasons: Repository<Season>,
    private readonly adminUnits: AdminUnitsService,
    private readonly dashboard: DashboardService
  ) {}

  /** The signed-in agent's own area: every farmer in their kebele (everything for a national role). */
  async forAgent(u: AuthUser) {
    const scope = scopeCondition(u, 'f', 'kebeleId');
    /** Farmers of this area, not deleted. */
    const farmersInScope = (): FarmerQuery => this.farmers.createQueryBuilder('f').where('f.deleted = false').andWhere(scope.sql, scope.params);

    const season = await this.seasons.findOneBy({ isCurrent: true });
    const timeline = season ? seasonTimeline({ id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn, applicationEndsOn: season.applicationEndsOn }, new Date()) : null;
    const unit = ownUnit(u);
    const kebele = unit ? await this.adminUnits.byId(unit).catch(() => null) : null;

    // Registrations per day (Ethiopian calendar days), last 14 days; today and this week come from the same numbers.
    const now = new Date();
    const days = Array.from({ length: 14 }, (_, i) => dayInEthiopia(new Date(now.getTime() - (13 - i) * DAY)));
    const perDayRows = await farmersInScope()
      .select(`TO_CHAR(f.createdAt AT TIME ZONE '${ZONE}', 'YYYY-MM-DD')`, 'date')
      .addSelect('COUNT(*)', 'count')
      .andWhere('f.createdAt >= :from', { from: new Date(now.getTime() - 15 * DAY) })
      .groupBy('date')
      .getRawMany<{ date: string; count: string }>();
    const perDay = days.map((date) => ({ date, count: Number(perDayRows.find((r) => r.date === date)?.count ?? 0) }));

    const farmerCount = await farmersInScope().getCount();
    const farmTotals = await this.farms
      .createQueryBuilder('fm')
      .innerJoin(Farmer, 'f', 'f.id = fm.farmerId')
      .select('COUNT(fm.id)', 'farms')
      .addSelect('COALESCE(SUM(fm.sizeHa), 0)', 'totalHa')
      .where('fm.active = true')
      .andWhere('f.deleted = false')
      .andWhere(scope.sql, scope.params)
      .getRawOne<{ farms: string; totalHa: string }>();
    const registeredThisMonth = await farmersInScope().andWhere('f.createdAt >= :from', { from: new Date(now.getTime() - 30 * DAY) }).getCount();

    const byApproval = (
      await farmersInScope()
        .select(approvalLevelSql('f.id'), 'level')
        .addSelect('COUNT(*)', 'count')
        .groupBy('level')
        .orderBy('count', 'DESC')
        .getRawMany<{ level: string; count: string }>()
    ).map((r) => ({ level: r.level, count: Number(r.count) }));

    const byFertilizer = (
      await this.demands
        .createQueryBuilder('d')
        .innerJoin(Farmer, 'f', 'f.id = d.farmerId')
        .select('d.type', 'type')
        .addSelect('COALESCE(SUM(d.requestedQtl), 0)', 'requestedQtl')
        .addSelect('COALESCE(SUM(d.recommendedQtl), 0)', 'recommendedQtl')
        .addSelect('COUNT(DISTINCT d.farmerId)', 'farmers')
        .where('f.deleted = false')
        .andWhere(scope.sql, scope.params)
        .groupBy('d.type')
        .orderBy('d.type')
        .getRawMany<{ type: string; requestedQtl: string; recommendedQtl: string; farmers: string }>()
    ).map((r) => ({ type: r.type, requestedQtl: round2(Number(r.requestedQtl)), recommendedQtl: round2(Number(r.recommendedQtl)), farmers: Number(r.farmers) }));

    const attention: Record<string, AttentionItem> = {};
    for (const [key, narrow] of Object.entries(ATTENTION)) {
      const [rows, count] = await narrow(farmersInScope()).select(['f.id', 'f.name']).orderBy('f.createdAt', 'DESC').take(5).getManyAndCount();
      attention[key] = { count, farmers: rows.map((r) => ({ id: r.id, name: r.name })) };
    }

    const recentFarmers = await farmersInScope().orderBy('f.createdAt', 'DESC').take(8).getMany();
    const ids = recentFarmers.map((f) => f.id);
    const sizes = new Map<string, number>();
    const levels = new Map<string, string>();
    if (ids.length) {
      for (const fm of await this.farms.find({ where: { farmerId: In(ids), active: true }, select: ['farmerId', 'sizeHa'] })) {
        sizes.set(fm.farmerId, (sizes.get(fm.farmerId) ?? 0) + Number(fm.sizeHa));
      }
      const rows = await this.farmers
        .createQueryBuilder('f')
        .select('f.id', 'id')
        .addSelect(approvalLevelSql('f.id'), 'level')
        .where('f.id IN (:...ids)', { ids })
        .getRawMany<{ id: string; level: string }>();
      for (const r of rows) levels.set(r.id, r.level);
    }

    const sync = await this.farmers
      .createQueryBuilder('f')
      .select('MAX(f.updatedAt)', 'm')
      .where('f.daUserId = :uid', { uid: u.id })
      .andWhere(`f.source = 'OFFLINE_SYNC'`)
      .getRawOne<{ m: Date | null }>();

    return {
      user: { name: u.name },
      kebele: kebele?.name ?? null,
      season: season
        ? { id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn, phase: timeline?.phase ?? null, dayOfSeason: timeline?.dayOfSeason ?? null, daysToEnd: timeline?.daysToEnd ?? null }
        : null,
      totals: {
        farmers: farmerCount,
        farms: Number(farmTotals?.farms ?? 0),
        totalHa: Number(farmTotals?.totalHa ?? 0),
        registeredToday: perDay[perDay.length - 1].count,
        registeredThisWeek: perDay.slice(-7).reduce((s, d) => s + d.count, 0),
        registeredThisMonth
      },
      byApproval,
      demand: {
        requestedQtl: round2(byFertilizer.reduce((s, r) => s + r.requestedQtl, 0)),
        recommendedQtl: round2(byFertilizer.reduce((s, r) => s + r.recommendedQtl, 0)),
        byFertilizer
      },
      attention,
      recent: recentFarmers.map((f) => ({
        id: f.id,
        name: f.name,
        kebele: f.kebele,
        farmSizeHa: round2(sizes.get(f.id) ?? 0),
        approvalLevel: levels.get(f.id) ?? 'Pending Kebele Review',
        createdAt: stamp(f.createdAt)
      })),
      registrationsPerDay: perDay,
      lastSync: sync?.m ? stamp(sync.m) : null,
      deadlines: await this.dashboard.upcomingDeadlines(u)
    };
  }
}
