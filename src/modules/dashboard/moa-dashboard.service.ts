import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { nowStamp, stamp } from '../../common/utils/helpers';
import { Errors } from '../../common/utils/errors';
import { isNational } from '../../common/utils/scope';
import { Region } from '../admin-units/entities/region.entity';
import { AdminUnitBoundary } from '../admin-units/entities/admin-unit-boundary.entity';
import { QuotaAdjustmentRequest, QuotaAllocation, QuotaAmendment } from '../quota/entities/quota.entities';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { AggregationService } from '../aggregation/aggregation.service';
import { DashboardService } from './dashboard.service';

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const OPEN_REQUEST_STATUSES = ['SUBMITTED', 'UNDER_REVIEW', 'APPEALED'];

export type RegionHealth = 'GOOD' | 'WATCH' | 'BEHIND' | 'NO_ALLOCATION';

const healthOf = (allocatedMT: number, receivedMT: number): { deliveryPct: number; health: RegionHealth } => {
  if (allocatedMT <= 0) return { deliveryPct: 0, health: 'NO_ALLOCATION' };
  const deliveryPct = round((receivedMT / allocatedMT) * 100);
  return { deliveryPct, health: deliveryPct >= 70 ? 'GOOD' : deliveryPct >= 40 ? 'WATCH' : 'BEHIND' };
};

/** The Ministry of Agriculture's national dashboard: one call gathers everything the page shows. */
@Injectable()
export class MoaDashboardService {
  constructor(
    @InjectRepository(Region) private readonly regions: Repository<Region>,
    @InjectRepository(AdminUnitBoundary) private readonly boundaries: Repository<AdminUnitBoundary>,
    @InjectRepository(QuotaAllocation) private readonly allocations: Repository<QuotaAllocation>,
    @InjectRepository(QuotaAmendment) private readonly amendments: Repository<QuotaAmendment>,
    @InjectRepository(QuotaAdjustmentRequest) private readonly adjustmentRequests: Repository<QuotaAdjustmentRequest>,
    private readonly dashboard: DashboardService,
    private readonly alerts: AlertsService,
    private readonly audit: AuditService,
    private readonly aggregation: AggregationService
  ) {}

  /**
   * Cumulative demand / allocated / received for the last six months. Months come from real timestamps;
   * anything without one is counted in the latest month, so the last point always equals today's total.
   */
  private async monthlyTrend(now: { demand: number; allocated: number; received: number }) {
    const months: string[] = [];
    const d = new Date();
    for (let i = 5; i >= 0; i--) months.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
    const demandRows: Array<{ m: string; v: string }> = await this.allocations.manager.query(
      `SELECT to_char(date_trunc('month', recommended_at), 'YYYY-MM') AS m, SUM(COALESCE(approved_qtl, requested_qtl)) / 10.0 AS v
         FROM farmer_demands WHERE recommended_at IS NOT NULL GROUP BY 1`
    );
    const allocRows: Array<{ m: string; v: string }> = await this.allocations.manager.query(
      `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS m, SUM(npsb_mt + urea_mt + other_mt) AS v
         FROM quota_allocations WHERE level = 'REGION' GROUP BY 1`
    );
    const cumulative = (rows: Array<{ m: string; v: string }>, total: number) =>
      months.map((month, i) =>
        i === months.length - 1 ? round(total) : round(rows.filter((r) => r.m <= month).reduce((s, r) => s + Number(r.v), 0))
      );
    const demand = cumulative(demandRows, now.demand).map((v, i, a) => (i < a.length - 1 ? Math.min(v, now.demand) : v));
    const allocated = cumulative(allocRows, now.allocated).map((v, i, a) => (i < a.length - 1 ? Math.min(v, now.allocated) : v));
    // Receipts carry no dates, so only today's figure is known.
    const received = months.map((_, i) => (i === months.length - 1 ? round(now.received) : 0));
    return months.map((month, i) => ({ month, demandMT: demand[i], allocatedMT: allocated[i], receivedMT: received[i] }));
  }

  async forMoa(u: AuthUser) {
    if (!isNational(u)) throw Errors.forbidden('The national dashboard is for national roles');
    const overview = await this.dashboard.overview(u);
    const demandSummary = await this.aggregation.nationalSummary();
    const demandMT = round(demandSummary.grossNationalDemandMT ?? 0);

    // Quota given to each region (the top line of the cascade) and what has reached it.
    const regionLines = await this.allocations.find({ where: { level: 'REGION' } });
    const byRegion = new Map<string, { npsb: number; urea: number; other: number; received: number }>();
    for (const l of regionLines) {
      const cur = byRegion.get(l.regionId) ?? { npsb: 0, urea: 0, other: 0, received: 0 };
      cur.npsb += l.npsbMt;
      cur.urea += l.ureaMt;
      cur.other += l.otherMt;
      cur.received += l.receivedMt;
      byRegion.set(l.regionId, cur);
    }

    const regionRows = await this.regions.find({ order: { sort: 'ASC', name: 'ASC' } });
    const outlines = new Map((await this.boundaries.find()).map((b) => [b.unitId, b.geometry]));

    const regions = regionRows.map((r) => {
      const q = byRegion.get(r.id) ?? { npsb: 0, urea: 0, other: 0, received: 0 };
      const allocatedMT = q.npsb + q.urea + q.other;
      return {
        id: r.id,
        name: r.name,
        code: r.code,
        demandMT: round(r.grossDemandMt),
        allocatedMT: round(allocatedMT),
        receivedMT: round(q.received),
        farmers: r.registeredFarmers,
        approvalStatus: r.approvalStatus,
        geometry: outlines.get(r.id) ?? null,
        ...healthOf(allocatedMT, q.received)
      };
    });

    const totals = regions.reduce(
      (s, r) => ({ demand: s.demand + r.demandMT, allocated: s.allocated + r.allocatedMT, received: s.received + r.receivedMT, farmers: s.farmers + r.farmers }),
      { demand: 0, allocated: 0, received: 0, farmers: 0 }
    );
    const fertilizers = (['npsb', 'urea'] as const).map((k) => {
      const allocated = [...byRegion.values()].reduce((s, v) => s + v[k], 0);
      return { type: k === 'npsb' ? 'NPSB' : 'Urea', allocatedMT: round(allocated) };
    });

    const trend = await this.monthlyTrend({ demand: demandMT, allocated: totals.allocated, received: totals.received });

    const openAlerts = (await this.alerts.visibleTo(u, await this.alerts.repo.find({ where: { resolved: false }, order: { timestamp: 'DESC' }, take: 50 })))
      .map((a) => this.alerts.toFrontend(a));
    const pendingAmendments = await this.amendments.find({ where: { status: 'PENDING_APPROVAL' }, order: { createdAt: 'DESC' }, take: 5 });
    const pendingAmendmentCount = await this.amendments.countBy({ status: 'PENDING_APPROVAL' });
    const lineNames = new Map(
      (pendingAmendments.length ? await this.allocations.findByIds(pendingAmendments.map((m) => m.allocationId)) : []).map((a) => [a.id, a.recipientName])
    );
    const pendingAdjustments = await this.adjustmentRequests.countBy(OPEN_REQUEST_STATUSES.map((status) => ({ status })));

    return {
      generatedAt: nowStamp(),
      season: overview.season,
      kpis: {
        grossDemandMT: demandMT,
        carryOverMT: round(overview.usableCarryOverMT ?? 0),
        netImportMT: round(overview.netImportRequirementMT ?? 0),
        allocatedMT: round(totals.allocated),
        receivedMT: round(totals.received),
        deliveryPct: healthOf(totals.allocated, totals.received).deliveryPct,
        registeredFarmers: overview.registeredFarmers ?? totals.farmers,
        qualityPassRate: overview.qualityPassRate ?? null,
        dailyDeliveryRateMT: overview.dailyDeliveryRateMT ?? null,
        activeTrucksInTransit: overview.activeTrucksInTransit ?? null,
        openRisks: openAlerts.length,
        criticalRisks: openAlerts.filter((a) => a.severity === 'CRITICAL_RED').length
      },
      fertilizers,
      trend,
      regions,
      pipeline: overview.pipeline,
      decisions: {
        amendments: pendingAmendmentCount,
        adjustmentRequests: pendingAdjustments,
        amendmentItems: pendingAmendments.map((m) => ({
          id: m.id,
          allocationId: m.allocationId,
          recipient: lineNames.get(m.allocationId) ?? m.allocationId,
          type: m.amendmentType,
          requestedBy: m.requestedBy,
          createdAt: stamp(m.createdAt)
        }))
      },
      alerts: openAlerts.slice(0, 6),
      activity: (await this.audit.list({ limit: 8 })).map((a) => ({
        id: a.id,
        timestamp: a.timestamp,
        user: a.user,
        role: a.role,
        action: a.action,
        target: a.target
      }))
    };
  }
}
