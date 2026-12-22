import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, SelectQueryBuilder } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { nowStamp, stamp } from '../../common/utils/helpers';
import { isNational, ownUnit, scopeCondition } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { DemandSubmission } from '../demand/entities/demand-submission.entity';
import { seasonTimeline } from '../demand/season-timeline';
import { Farm } from '../farmers/entities/farm.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { DemandPackage } from '../reviews/packages/entities/demand-package.entity';
import { Season } from '../seasons/entities/season.entity';
import { DashboardService } from './dashboard.service';

const ZONE = 'Africa/Addis_Ababa';
const DAY = 86_400_000;
const dayInEthiopia = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(d); // YYYY-MM-DD
const round2 = (n: number) => Math.round(n * 100) / 100;
/** The registration form's name for a type is NPS_B; the dashboards show NPSB. */
const typeName = (t: string) => (t === 'NPS_B' ? 'NPSB' : t);
/** A request above the recommendation by more than this is flagged (same rule as the review screens). */
const CEILING = 1.15;

type SubmissionQuery = SelectQueryBuilder<DemandSubmission>;

@Injectable()
export class KebeleDashboardService {
  constructor(
    @InjectRepository(Farmer) private readonly farmers: Repository<Farmer>,
    @InjectRepository(Farm) private readonly farms: Repository<Farm>,
    @InjectRepository(DemandSubmission) private readonly submissions: Repository<DemandSubmission>,
    @InjectRepository(DemandLine) private readonly lines: Repository<DemandLine>,
    @InjectRepository(DemandPackage) private readonly packages: Repository<DemandPackage>,
    @InjectRepository(Season) private readonly seasons: Repository<Season>,
    private readonly adminUnits: AdminUnitsService,
    private readonly dashboard: DashboardService
  ) {}

  /** The kebele officer's own area: every request of their kebele (everything for a national role). */
  async forOfficer(u: AuthUser) {
    const farmerScope = scopeCondition(u, 'f', 'kebeleId');
    const submissionScope = scopeCondition(u, 'ds', 'adminUnitId');
    const farmersInScope = () => this.farmers.createQueryBuilder('f').where('f.deleted = false').andWhere(farmerScope.sql, farmerScope.params);

    const season = await this.seasons.findOneBy({ isCurrent: true });
    const timeline = season ? seasonTimeline({ id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn, applicationEndsOn: season.applicationEndsOn }, new Date()) : null;
    const unit = ownUnit(u);
    const unitRow = unit ? await this.adminUnits.byId(unit).catch(() => null) : null;
    const kebeleUnit = unitRow?.type === 'KEBELE' ? unitRow : null;

    /** Requests of the current season in this area (farmers not deleted). */
    const requests = (): SubmissionQuery =>
      this.submissions
        .createQueryBuilder('ds')
        .innerJoin('ds.farmer', 'f')
        .where('f.deleted = false')
        .andWhere('ds.seasonId = :seasonId', { seasonId: season?.id ?? '' })
        .andWhere(submissionScope.sql, submissionScope.params);

    // ---- queue: counts by decision, the age of the oldest waiting request, and the ones above the ceiling
    const byStatus = season
      ? await requests().select('ds.status', 'status').addSelect('COUNT(*)', 'n').groupBy('ds.status').getRawMany<{ status: string; n: string }>()
      : [];
    const count = (...statuses: string[]) => byStatus.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + Number(r.n), 0);

    const pending = season ? await requests().leftJoinAndSelect('ds.lines', 'dl').leftJoinAndSelect('ds.farmer', 'pf').andWhere(`ds.status = 'SUBMITTED'`).orderBy('ds.submittedAt', 'ASC').getMany() : [];
    const overCeiling = (s: DemandSubmission) =>
      (s.qualityFlags?.length ?? 0) > 0 || (s.lines ?? []).some((l) => Number(l.recommendedQtl) > 0 && Number(l.requestedQtl) > Number(l.recommendedQtl) * CEILING);
    const oldest = pending.find((s) => s.submittedAt)?.submittedAt;
    const oldestPendingDays = oldest ? Math.max(0, Math.floor((Date.now() - new Date(oldest).getTime()) / DAY)) : 0;

    const awaitingRows = pending.slice(0, 8);
    const sizes = new Map<string, number>();
    if (awaitingRows.length) {
      for (const fm of await this.farms.find({ where: { farmerId: In(awaitingRows.map((s) => s.farmerId)), active: true }, select: ['farmerId', 'sizeHa'] })) {
        sizes.set(fm.farmerId, (sizes.get(fm.farmerId) ?? 0) + Number(fm.sizeHa));
      }
    }

    // ---- demand of the season: requested, recommended and approved per fertilizer
    const lineRows = season
      ? await this.lines
          .createQueryBuilder('dl')
          .innerJoin('dl.submission', 'ds')
          .innerJoin('ds.farmer', 'f')
          .select('dl.fertilizerType', 'type')
          .addSelect('COALESCE(SUM(dl.requestedQtl), 0)', 'requestedQtl')
          .addSelect('COALESCE(SUM(dl.recommendedQtl), 0)', 'recommendedQtl')
          .addSelect('COALESCE(SUM(dl.approvedQtl), 0)', 'approvedQtl')
          .where('f.deleted = false')
          .andWhere('ds.seasonId = :seasonId', { seasonId: season.id })
          .andWhere(submissionScope.sql, submissionScope.params)
          .groupBy('dl.fertilizerType')
          .getRawMany<{ type: string; requestedQtl: string; recommendedQtl: string; approvedQtl: string }>()
      : [];
    const merged = new Map<string, { type: string; requestedQtl: number; recommendedQtl: number; approvedQtl: number }>();
    for (const r of lineRows) {
      const type = typeName(r.type);
      const row = merged.get(type) ?? { type, requestedQtl: 0, recommendedQtl: 0, approvedQtl: 0 };
      row.requestedQtl += Number(r.requestedQtl);
      row.recommendedQtl += Number(r.recommendedQtl);
      row.approvedQtl += Number(r.approvedQtl);
      merged.set(type, row);
    }
    const byFertilizer = [...merged.values()].sort((a, b) => a.type.localeCompare(b.type)).map((r) => ({ type: r.type, requestedQtl: round2(r.requestedQtl), recommendedQtl: round2(r.recommendedQtl), approvedQtl: round2(r.approvedQtl) }));

    // ---- totals of the area
    const farmerCount = await farmersInScope().getCount();
    const farmTotals = await this.farms
      .createQueryBuilder('fm')
      .innerJoin(Farmer, 'f', 'f.id = fm.farmerId')
      .select('COUNT(fm.id)', 'farms')
      .addSelect('COALESCE(SUM(fm.sizeHa), 0)', 'totalHa')
      .where('fm.active = true')
      .andWhere('f.deleted = false')
      .andWhere(farmerScope.sql, farmerScope.params)
      .getRawOne<{ farms: string; totalHa: string }>();

    // ---- registrations per day (Ethiopian calendar days), last 14 days
    const now = new Date();
    const days = Array.from({ length: 14 }, (_, i) => dayInEthiopia(new Date(now.getTime() - (13 - i) * DAY)));
    const perDayRows = await farmersInScope()
      .select(`TO_CHAR(f.createdAt AT TIME ZONE '${ZONE}', 'YYYY-MM-DD')`, 'date')
      .addSelect('COUNT(*)', 'count')
      .andWhere('f.createdAt >= :from', { from: new Date(now.getTime() - 15 * DAY) })
      .groupBy('date')
      .getRawMany<{ date: string; count: string }>();
    const perDay = days.map((date) => ({ date, count: Number(perDayRows.find((r) => r.date === date)?.count ?? 0) }));

    // ---- what each development agent of the area is doing
    const agentRows = await farmersInScope()
      .select('f.daUserId', 'daUserId')
      .addSelect('MAX(f.daName)', 'daName')
      .addSelect('COUNT(*)', 'farmers')
      .andWhere('f.daUserId IS NOT NULL')
      .groupBy('f.daUserId')
      .orderBy('farmers', 'DESC')
      .limit(6)
      .getRawMany<{ daUserId: string; daName: string | null; farmers: string }>();
    const agentIds = agentRows.map((a) => a.daUserId);
    const weekByAgent = new Map<string, number>();
    const pendingByAgent = new Map<string, number>();
    if (agentIds.length) {
      for (const r of await farmersInScope()
        .select('f.daUserId', 'daUserId')
        .addSelect('COUNT(*)', 'n')
        .andWhere('f.daUserId IN (:...agentIds)', { agentIds })
        .andWhere('f.createdAt >= :week', { week: new Date(now.getTime() - 7 * DAY) })
        .groupBy('f.daUserId')
        .getRawMany<{ daUserId: string; n: string }>()) {
        weekByAgent.set(r.daUserId, Number(r.n));
      }
      if (season) {
        for (const r of await requests()
          .select('f.daUserId', 'daUserId')
          .addSelect('COUNT(*)', 'n')
          .andWhere(`ds.status = 'SUBMITTED'`)
          .andWhere('f.daUserId IN (:...agentIds)', { agentIds })
          .groupBy('f.daUserId')
          .getRawMany<{ daUserId: string; n: string }>()) {
          pendingByAgent.set(r.daUserId, Number(r.n));
        }
      }
    }

    // ---- the package this kebele sends to the woreda for the season
    let pkg: {
      status: string;
      revision: number | null;
      submittedAt: string | null;
      memberCount: number;
      totalApprovedQtl: number;
      undecidedCount: number;
      canSubmit: boolean;
    } | null = null;
    if (kebeleUnit && season) {
      const latest = await this.packages.findOne({ where: { adminUnitId: kebeleUnit.id, seasonId: season.id }, order: { revision: 'DESC' } });
      const approved = count('KEBELE_APPROVED');
      const undecided = count('SUBMITTED');
      const open = !latest || latest.status === 'OPEN' || latest.status === 'RETURNED';
      pkg = {
        status: latest?.status ?? (approved > 0 ? 'OPEN' : 'NOT_STARTED'),
        revision: latest?.revision ?? null,
        submittedAt: stamp(latest?.submittedAt ?? null),
        // an open package collects the approved requests as they come: its stored counts only settle at submission
        memberCount: latest && latest.status !== 'OPEN' ? latest.memberCount : approved,
        totalApprovedQtl: latest && latest.status !== 'OPEN' ? Number(latest.totalApprovedQtl) : round2(byFertilizer.reduce((s, r) => s + r.approvedQtl, 0)),
        undecidedCount: undecided,
        canSubmit: open && approved > 0 && undecided === 0
      };
    }

    return {
      user: { name: u.name },
      kebele: kebeleUnit?.name ?? (isNational(u) ? null : (unitRow?.name ?? null)),
      season: season
        ? { id: season.id, name: season.name, type: season.type, startsOn: season.startsOn, endsOn: season.endsOn, phase: timeline?.phase ?? null, dayOfSeason: timeline?.dayOfSeason ?? null, daysToEnd: timeline?.daysToEnd ?? null }
        : null,
      queue: {
        pendingReview: count('SUBMITTED'),
        oldestPendingDays,
        flaggedAnomalies: pending.filter(overCeiling).length,
        returnedForRevision: count('REVISION_REQUESTED', 'PARTIALLY_APPROVED'),
        partiallyApproved: count('PARTIALLY_APPROVED'),
        rejected: count('REJECTED'),
        approved: count('KEBELE_APPROVED')
      },
      awaiting: awaitingRows.map((s) => ({
        submissionId: s.id,
        farmerId: s.farmerId,
        farmerName: s.farmer?.name ?? s.farmerId,
        farmSizeHa: round2(sizes.get(s.farmerId) ?? 0),
        requestedQtl: round2(Number(s.totalRequestedQtl)),
        recommendedQtl: round2(Number(s.totalRecommendedQtl)),
        submittedAt: stamp(s.submittedAt),
        flagged: overCeiling(s),
        daName: s.farmer?.daName ?? null
      })),
      demand: {
        requestedQtl: round2(byFertilizer.reduce((s, r) => s + r.requestedQtl, 0)),
        recommendedQtl: round2(byFertilizer.reduce((s, r) => s + r.recommendedQtl, 0)),
        approvedQtl: round2(byFertilizer.reduce((s, r) => s + r.approvedQtl, 0)),
        byFertilizer
      },
      totals: { farmers: farmerCount, farms: Number(farmTotals?.farms ?? 0), totalHa: round2(Number(farmTotals?.totalHa ?? 0)) },
      daActivity: agentRows.map((a) => ({
        daName: a.daName ?? a.daUserId,
        farmers: Number(a.farmers),
        registeredThisWeek: weekByAgent.get(a.daUserId) ?? 0,
        pendingCount: pendingByAgent.get(a.daUserId) ?? 0
      })),
      registrationsPerDay: perDay,
      package: pkg,
      deadlines: await this.dashboard.upcomingDeadlines(u),
      lastUpdated: nowStamp()
    };
  }
}
