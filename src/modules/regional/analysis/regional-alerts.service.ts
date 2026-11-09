import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, Like } from 'typeorm';
import { AlertSeverity, RULES } from '../../../common/constants/rules';
import { round } from '../../../common/utils/helpers';
import { AdminUnit } from '../../admin-units/entities/admin-unit.entity';
import { AdminUnitsService } from '../../admin-units/admin-units.service';
import { ALL_TYPES, DemandTotal } from '../../aggregation/entities/demand-total.entity';
import { AlertsService } from '../../alerts/alerts.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { SeasonsService } from '../../seasons/seasons.service';
import { Season } from '../../seasons/entities/season.entity';
import { SettingsService } from '../../settings/settings.service';
import { RegionalAnalysisService } from './regional-analysis.service';

/** Settings key `regionalAlerts`: `{ ...thresholds, [regionId]: { ...overrides } }` (REQ-1.2-006). */
export interface RegionalAlertThresholds {
  anomalyPct: number;
  soilMismatchPct: number;
  /** Days a zone package may wait at the region: Medium / High / Critical */
  pendingDays: [number, number, number];
  /** Standard deviations from the unit's own history (needs `minHistorySeasons` earlier seasons) */
  discrepancySigma: number;
  minHistorySeasons: number;
}

export const DEFAULT_REGIONAL_ALERTS: RegionalAlertThresholds = {
  anomalyPct: RULES.anomalyThresholdPct,
  soilMismatchPct: RULES.anomalyThresholdPct,
  pendingDays: [3, 5, 7],
  discrepancySigma: 2,
  minHistorySeasons: 3
};

interface Finding {
  key: string;
  unitId: string;
  severity: AlertSeverity;
  title: string;
  trigger: string;
  action: string;
}

const SOURCE = 'REGIONAL_ANALYSIS';
const SEVERITIES: AlertSeverity[] = ['MEDIUM_YELLOW', 'HIGH_ORANGE', 'CRITICAL_RED'];

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const stdev = (v: number[]) => Math.sqrt(mean(v.map(x => (x - mean(v)) ** 2)));

/**
 * Expert alert rules for a region and season: anomaly, pending approval, soil mismatch and history discrepancy.
 * Each condition raises one deduplicated alert and resolves it when the condition clears.
 */
@Injectable()
export class RegionalAlertsService {
  private readonly logger = new Logger('RegionalAlerts');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
    private readonly adminUnits: AdminUnitsService,
    private readonly analysis: RegionalAnalysisService,
    private readonly alerts: AlertsService,
    private readonly notifications: NotificationsService,
    private readonly seasons: SeasonsService,
    private readonly settings: SettingsService
  ) {}

  async thresholds(regionId: string): Promise<RegionalAlertThresholds> {
    const s = await this.settings.get<any>('regionalAlerts', {});
    return { ...DEFAULT_REGIONAL_ALERTS, ...(s ?? {}), ...(s?.[regionId] ?? {}) };
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'efmis-regional-alerts' })
  async tick() {
    if (!this.config.get<boolean>('schedulerEnabled')) return;
    try {
      const season = await this.seasons.current();
      if (!season) return;
      for (const region of await this.ds.getRepository(AdminUnit).find({ where: { type: 'REGION', active: true } })) {
        await this.evaluate(region, season.id);
      }
    } catch (err) {
      this.logger.error(`Regional alert run failed: ${(err as Error).message}`);
    }
  }

  async evaluate(region: AdminUnit, seasonId: string) {
    const th = await this.thresholds(region.id);
    const season = await this.seasons.byId(seasonId);
    const zones = await this.adminUnits.activeChildren(region.id);
    const findings = [
      ...(await this.demandRules(region, zones, season, th)),
      ...(await this.pendingRule(region, zones, seasonId, th)),
      ...(await this.soilRule(region, seasonId, th))
    ];

    let raised = 0;
    for (const f of findings) {
      const result = await this.alerts.raise({
        severity: f.severity, category: 'Regional Analysis', title: f.title, trigger: f.trigger, actionRequired: f.action,
        affectedArea: region.name, unitId: f.unitId, sourceType: SOURCE, sourceId: region.id, dedupeKey: f.key, notifyRoles: []
      });
      if (result.created) {
        raised++;
        await this.notify(region, f);
      } else if (result.resolved) {
        await this.alerts.repo.update({ id: result.id }, { resolved: false, status: 'OPEN', resolvedAt: null, resolvedBy: null });
        raised++;
      }
    }

    // Resolve alerts of this region and season whose condition no longer holds
    const prefix = `REGAN:${region.id}:${seasonId}:`;
    const active = new Set(findings.map(f => f.key));
    const stale = (await this.alerts.repo.find({ where: { dedupeKey: Like(`${prefix}%`), resolved: false } })).filter(a => !active.has(a.dedupeKey!));
    for (const a of stale) {
      await this.alerts.repo.update({ id: a.id }, { resolved: true, status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: 'system', resolutionNotes: 'Condition cleared' });
    }
    return { regionId: region.id, seasonId, active: findings.length, raised, resolved: stale.length, findings: findings.map(f => ({ key: f.key, severity: f.severity, title: f.title })) };
  }

  private async notify(region: AdminUnit, f: Finding) {
    const channels: Array<'IN_APP' | 'EMAIL' | 'SMS'> = f.severity === 'CRITICAL_RED' ? ['IN_APP', 'EMAIL', 'SMS'] : f.severity === 'HIGH_ORANGE' ? ['IN_APP', 'EMAIL'] : ['IN_APP'];
    const base = { title: `[${f.severity}] ${f.title}`, message: f.trigger, link: `/regional/${region.id}`, channels };
    await this.notifications.notify({ ...base, role: 'REGION', unitId: region.id });
    await this.notifications.notify({ ...base, role: 'MOA' });
  }

  /** Previous seasons of the same kind (Meher with Meher), newest first. */
  private async history(season: Season): Promise<Season[]> {
    return (await this.seasons.list()).filter(s => s.type === season.type && s.year < season.year).sort((a, b) => b.year - a.year);
  }

  /** Anomaly (change vs previous season) and discrepancy (vs the unit's own history) per zone. */
  private async demandRules(region: AdminUnit, zones: AdminUnit[], season: Season, th: RegionalAlertThresholds): Promise<Finding[]> {
    const past = await this.history(season);
    if (!past.length || !zones.length) return [];
    const rows = await this.ds.getRepository(DemandTotal).createQueryBuilder('t')
      .where('t.stage = :stage AND t.seasonId IN (:...ids) AND t.unitId IN (:...units)', {
        stage: 'REGION_APPROVED', ids: [season.id, ...past.map(s => s.id)], units: zones.map(z => z.id)
      }).getMany();
    const qtl = (seasonId: string, unitId: string, type: string) =>
      rows
        .filter(
          r =>
            r.seasonId === seasonId &&
            r.unitId === unitId &&
            (r.fertilizerType === type || (type === 'NPSB' && (r.fertilizerType === 'NPS_B' || r.fertilizerType === 'NPS')))
        )
        .reduce((sum, r) => sum + Number(r.quintals ?? 0), 0);
    const types = [ALL_TYPES, ...RULES.fertilizerTypes];
    const out: Finding[] = [];

    for (const z of zones) {
      for (const type of types) {
        const now = qtl(season.id, z.id, type);
        const before = qtl(past[0].id, z.id, type);
        if (!now || !before) continue;
        const pct = round(((now - before) / before) * 100, 1);
        if (Math.abs(pct) <= th.anomalyPct) continue;
        out.push({
          key: `REGAN:${region.id}:${season.id}:ANOMALY:${z.id}:${type}`, unitId: z.id,
          severity: Math.abs(pct) > th.anomalyPct * 2 ? 'HIGH_ORANGE' : 'MEDIUM_YELLOW',
          title: `${z.name}: ${type === ALL_TYPES ? 'total' : type} demand ${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}% on ${past[0].name}`,
          trigger: `Approved demand ${round(now / 10, 1)} MT against ${round(before / 10, 1)} MT in ${past[0].name} (threshold ±${th.anomalyPct}%)`,
          action: 'Review the zone package adjustments and the woreda figures behind the change'
        });
      }
      const hist = past.map(s => qtl(s.id, z.id, ALL_TYPES)).filter(v => v > 0);
      const now = qtl(season.id, z.id, ALL_TYPES);
      if (hist.length >= th.minHistorySeasons && now) {
        const sd = stdev(hist);
        const sigma = sd ? (now - mean(hist)) / sd : 0;
        if (Math.abs(sigma) > th.discrepancySigma) {
          out.push({
            key: `REGAN:${region.id}:${season.id}:DISCREPANCY:${z.id}`, unitId: z.id, severity: 'HIGH_ORANGE',
            title: `${z.name}: demand is ${round(Math.abs(sigma), 1)} standard deviations ${sigma > 0 ? 'above' : 'below'} its history`,
            trigger: `Approved demand ${round(now / 10, 1)} MT; mean of ${hist.length} earlier seasons ${round(mean(hist) / 10, 1)} MT`,
            action: 'Confirm the figure with the zone before the regional submission'
          });
        }
      }
    }
    return out;
  }

  /** Zone packages waiting at the region: Medium / High / Critical after 3 / 5 / 7 days. */
  private async pendingRule(region: AdminUnit, zones: AdminUnit[], seasonId: string, th: RegionalAlertThresholds): Promise<Finding[]> {
    if (!zones.length) return [];
    const rows: Array<{ id: string; admin_unit_id: string; days: string }> = await this.ds.query(
      `SELECT id, admin_unit_id, EXTRACT(EPOCH FROM (now() - submitted_at)) / 86400 AS days
       FROM demand_packages WHERE season_id = $1 AND unit_type = 'ZONE' AND status IN ('SUBMITTED', 'UNDER_REVIEW')
         AND submitted_at IS NOT NULL AND admin_unit_id = ANY($2)`,
      [seasonId, zones.map(z => z.id)]
    );
    const out: Finding[] = [];
    for (const r of rows) {
      const days = Number(r.days);
      const tier = th.pendingDays.filter(d => days >= d).length;
      if (!tier) continue;
      const zone = zones.find(z => z.id === r.admin_unit_id)!;
      out.push({
        key: `REGAN:${region.id}:${seasonId}:PENDING:${r.admin_unit_id}:${tier}`, unitId: r.admin_unit_id, severity: SEVERITIES[tier - 1],
        title: `${zone.name} package waiting ${Math.floor(days)} days for regional review`,
        trigger: `Zone package ${r.id} submitted ${Math.floor(days)} days ago (limits ${th.pendingDays.join(' / ')} days)`,
        action: 'Approve, adjust or return the zone package'
      });
    }
    return out;
  }

  /** Demand against the NSIS soil need beyond the threshold (zone level). */
  private async soilRule(region: AdminUnit, seasonId: string, th: RegionalAlertThresholds): Promise<Finding[]> {
    const overlay = await this.analysis.soilOverlay(region, seasonId, 'DEMAND_VS_SOIL', 'zone');
    return overlay.units
      .filter(u => u.differencePct !== null && Math.abs(u.differencePct) > th.soilMismatchPct && u.demandQtl > 0)
      .map(u => ({
        key: `REGAN:${region.id}:${seasonId}:SOIL:${u.unitId}`, unitId: u.unitId,
        severity: (u.hotspot ? 'HIGH_ORANGE' : 'MEDIUM_YELLOW') as AlertSeverity,
        title: `${u.name}: demand ${Math.abs(u.differencePct!)}% ${u.differencePct! > 0 ? 'above' : 'below'} the soil-based need`,
        trigger: `Demand ${u.demandQtl} qtl against ${u.soilNeedQtl} qtl from NSIS rates (${u.confidence} confidence, threshold ${th.soilMismatchPct}%)`,
        action: `${u.suggestion === 'DECREASE' ? 'Consider reducing' : 'Consider increasing'} the zone's demand: ${u.basis}`
      }));
  }
}
