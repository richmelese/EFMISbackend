import { Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { DomainEvents } from '../../common/events';
import { roundTo } from '../../common/utils/decimal';
import { AlertsService } from '../alerts/alerts.service';
import { DemandReviewedEvent } from '../demand/events/demand-reviewed.event';
import { FarmerDeleted } from '../farmers/events/farmer-deleted.event';
import { DemandPackageStatusChanged } from '../reviews/packages/events/demand-package-status-changed.event';
import { ALL_TYPES, DemandTotalsCheck, TOTAL_STAGES, TotalsDifference, TotalStage } from './entities/demand-total.entity';

/** A base unit's contribution: kebele rows for KEBELE_ / WOREDA_APPROVED, woreda rows for ZONE_APPROVED. */
export interface BaseRow {
  unitId: string;
  stage: TotalStage;
  fertilizerType: string;
  quintals: number;
  farmers: number;
}

/** Differences smaller than this (quintals) are rounding, not a mismatch. */
const TOLERANCE = 0.005;
const MAX_STORED_DIFFERENCES = 200;

/**
 * Farmers per base unit from package members (alias pm) of the packages selected by `fromWhere` (base package alias
 * `p`): per fertilizer type (a member with a positive quantity of it) and over all types (fertilizer_type NULL).
 */
const farmersSql = (fromWhere: string, p: string) => `
  SELECT ${p}.admin_unit_id AS unit_id, t.key AS fertilizer_type, COUNT(DISTINCT pm.farmer_id) AS farmers
  ${fromWhere.replace('WHERE', 'CROSS JOIN LATERAL jsonb_each_text(pm.lines) t WHERE (t.value)::numeric > 0 AND')}
  GROUP BY ${p}.admin_unit_id, t.key
  UNION ALL
  SELECT ${p}.admin_unit_id, NULL, COUNT(DISTINCT pm.farmer_id) ${fromWhere} GROUP BY ${p}.admin_unit_id`;

/**
 * Per stage, the SQL that yields base rows (unit_id, fertilizer_type, quintals, farmers) for a season ($1), optionally
 * for one base unit ($2). fertilizer_type NULL = the unit's total over every type (distinct farmers).
 *  - KEBELE_APPROVED: requests the kebele approved (approved lines; deleted farmers' requests leave the totals)
 *  - WOREDA_APPROVED: kebele packages the woreda approved — final (adjusted) quantities; farmers = the package's requests
 *  - ZONE_APPROVED:   woreda packages the zone approved — final quantities; farmers = requests of their approved kebele packages
 */
const BASE_SQL: Record<TotalStage, { quintals: string; farmers: string }> = {
  KEBELE_APPROVED: {
    quintals: `
      SELECT ds.admin_unit_id AS unit_id, dl.fertilizer_type, SUM(COALESCE(dl.approved_qtl, 0)) AS quintals, COUNT(DISTINCT ds.farmer_id) AS farmers
      FROM demand_submissions ds
      JOIN demand_lines dl ON dl.submission_id = ds.id AND dl.status IS DISTINCT FROM 'REVISION_REQUESTED'
      JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
      WHERE ds.season_id = $1 AND ds.status = 'KEBELE_APPROVED' AND ($2::varchar IS NULL OR ds.admin_unit_id = $2)
      GROUP BY GROUPING SETS ((ds.admin_unit_id, dl.fertilizer_type), (ds.admin_unit_id))`,
    farmers: ''
  },
  WOREDA_APPROVED: {
    quintals: `
      SELECT p.admin_unit_id AS unit_id, l.fertilizer_type, SUM(l.final_qtl) AS quintals
      FROM demand_packages p JOIN demand_package_lines l ON l.package_id = p.id
      WHERE p.season_id = $1 AND p.unit_type = 'KEBELE' AND p.status = 'APPROVED' AND ($2::varchar IS NULL OR p.admin_unit_id = $2)
      GROUP BY GROUPING SETS ((p.admin_unit_id, l.fertilizer_type), (p.admin_unit_id))`,
    farmers: farmersSql(`
      FROM demand_packages p
      JOIN demand_package_members pm ON pm.package_id = p.id AND pm.submission_id IS NOT NULL
      WHERE p.season_id = $1 AND p.unit_type = 'KEBELE' AND p.status = 'APPROVED' AND ($2::varchar IS NULL OR p.admin_unit_id = $2)`, 'p')
  },
  ZONE_APPROVED: {
    quintals: `
      SELECT w.admin_unit_id AS unit_id, l.fertilizer_type, SUM(l.final_qtl) AS quintals
      FROM demand_packages w JOIN demand_package_lines l ON l.package_id = w.id
      WHERE w.season_id = $1 AND w.unit_type = 'WOREDA' AND w.status = 'APPROVED' AND ($2::varchar IS NULL OR w.admin_unit_id = $2)
      GROUP BY GROUPING SETS ((w.admin_unit_id, l.fertilizer_type), (w.admin_unit_id))`,
    farmers: farmersSql(`
      FROM demand_packages w
      JOIN demand_package_members wm ON wm.package_id = w.id AND wm.child_package_id IS NOT NULL AND wm.released_at IS NULL
      JOIN demand_packages k ON k.id = wm.child_package_id AND k.status = 'APPROVED'
      JOIN demand_package_members pm ON pm.package_id = k.id AND pm.submission_id IS NOT NULL
      WHERE w.season_id = $1 AND w.unit_type = 'WOREDA' AND w.status = 'APPROVED' AND ($2::varchar IS NULL OR w.admin_unit_id = $2)`, 'w')
  }
};

const key = (unitId: string, type: string) => `${unitId}|${type}`;

/**
 * Real demand totals (Phase 5 Stage C, REQ-1.2-001): demand_totals per unit (kebele → national), season, stage and
 * fertilizer type, always equal to the sum of approved demand.
 *  - By event, in the transaction of the change: a kebele decision, a package decision or a farmer deletion recomputes
 *    the one base unit it touches and adds the difference to that unit and every unit above it.
 *  - Nightly (and for a season without totals at start-up): rebuild from the demand lines and packages, compare with
 *    what was stored, keep the comparison (demand_totals_checks) and alert the system administrators on a mismatch.
 */
@Injectable()
export class TotalsService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(TotalsService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
    private readonly events: DomainEvents,
    private readonly alerts: AlertsService
  ) {}

  onModuleInit() {
    this.events.subscribe(DemandReviewedEvent, (e, m) => this.refresh('KEBELE_APPROVED', e.seasonId, e.adminUnitId, m));
    this.events.subscribe(DemandPackageStatusChanged, async (e, m) => {
      if (e.unitType === 'KEBELE') await this.refresh('WOREDA_APPROVED', e.seasonId, e.adminUnitId, m);
      if (e.unitType === 'WOREDA') await this.refresh('ZONE_APPROVED', e.seasonId, e.adminUnitId, m);
    });
    this.events.subscribe(FarmerDeleted, async (e, m) => {
      const run = async (tx: EntityManager) => {
        const seasons: Array<{ season_id: string }> = await tx.query(
          `SELECT DISTINCT season_id FROM demand_submissions WHERE farmer_id = $1 AND status = 'KEBELE_APPROVED'`, [e.farmerId]
        );
        for (const s of seasons) await this.refresh('KEBELE_APPROVED', s.season_id, e.kebeleId, tx);
      };
      await (m ? run(m) : this.ds.transaction(run));
    });
  }

  /** A deployment (or a database restored without totals) is filled once at start-up. */
  async onApplicationBootstrap() {
    try {
      const missing: Array<{ season_id: string }> = await this.ds.query(
        `SELECT DISTINCT ds.season_id FROM demand_submissions ds
         WHERE ds.status = 'KEBELE_APPROVED' AND NOT EXISTS (SELECT 1 FROM demand_totals t WHERE t.season_id = ds.season_id)`
      );
      for (const s of missing) await this.rebuild(s.season_id);
    } catch (err) {
      // the table may not exist yet (migrations not run): the nightly rebuild fills it later
      this.logger.warn(`Start-up totals check skipped: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ base rows

  /** Base rows of a stage for a season (all base units, or one). */
  async baseRows(stage: TotalStage, seasonId: string, m: EntityManager, unitId: string | null = null): Promise<BaseRow[]> {
    const sql = BASE_SQL[stage];
    const qRows: Array<{ unit_id: string; fertilizer_type: string | null; quintals: string; farmers?: string }> = await m.query(sql.quintals, [seasonId, unitId]);
    const farmers = new Map<string, number>();
    if (sql.farmers) {
      for (const r of await m.query(sql.farmers, [seasonId, unitId]) as Array<{ unit_id: string; fertilizer_type: string | null; farmers: string }>) {
        farmers.set(key(r.unit_id, r.fertilizer_type ?? ALL_TYPES), Number(r.farmers));
      }
    }
    return qRows.map(r => {
      const type = r.fertilizer_type ?? ALL_TYPES;
      return {
        unitId: r.unit_id, stage, fertilizerType: type, quintals: roundTo(Number(r.quintals), 2),
        farmers: sql.farmers ? farmers.get(key(r.unit_id, type)) ?? 0 : Number(r.farmers)
      };
    });
  }

  // ------------------------------------------------------------------ by event

  /**
   * Recompute one base unit's rows for a stage and add the difference to it and every unit above it. A shared season
   * lock lets refreshes run side by side but not during a rebuild; the unit lock serialises refreshes of one unit.
   */
  async refresh(stage: TotalStage, seasonId: string, unitId: string, m?: EntityManager): Promise<void> {
    const run = async (tx: EntityManager) => {
      await tx.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [`demand_totals:${seasonId}`]);
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`demand_totals:${seasonId}:${stage}:${unitId}`]);
      const fresh = await this.baseRows(stage, seasonId, tx, unitId);
      const stored: Array<{ fertilizer_type: string; quintals: string; farmer_count: number }> = await tx.query(
        `SELECT fertilizer_type, quintals, farmer_count FROM demand_totals WHERE season_id = $1 AND unit_id = $2 AND stage = $3`,
        [seasonId, unitId, stage]
      );
      const deltas = new Map<string, { q: number; f: number }>();
      for (const s of stored) deltas.set(s.fertilizer_type, { q: -Number(s.quintals), f: -s.farmer_count });
      for (const r of fresh) {
        const d = deltas.get(r.fertilizerType) ?? { q: 0, f: 0 };
        deltas.set(r.fertilizerType, { q: d.q + r.quintals, f: d.f + r.farmers });
      }
      const changes = [...deltas.entries()]
        .map(([type, d]) => ({ type, q: roundTo(d.q, 2), f: d.f }))
        .filter(d => Math.abs(d.q) >= TOLERANCE || d.f !== 0)
        .sort((a, b) => a.type.localeCompare(b.type));
      if (!changes.length) return;
      // the unit and every unit above it, top-down (one order for every transaction: no deadlock)
      await tx.query(
        `INSERT INTO demand_totals (season_id, unit_id, stage, fertilizer_type, unit_type, parent_unit_id, quintals, farmer_count, last_event_at)
         SELECT $1, a.id, $2, c.type, a.type, a.parent_id, c.q, c.f, now()
         FROM admin_units u
         JOIN admin_units a ON a.path @> u.path
         CROSS JOIN unnest($4::varchar[], $5::numeric[], $6::int[]) AS c(type, q, f)
         WHERE u.id = $3
         ORDER BY nlevel(a.path), c.type
         ON CONFLICT (season_id, unit_id, stage, fertilizer_type) DO UPDATE
           SET quintals = demand_totals.quintals + EXCLUDED.quintals,
               farmer_count = demand_totals.farmer_count + EXCLUDED.farmer_count,
               last_event_at = now()`,
        [seasonId, stage, unitId, changes.map(c => c.type), changes.map(c => c.q), changes.map(c => c.f)]
      );
    };
    await (m ? run(m) : this.ds.transaction(run));
  }

  // ------------------------------------------------------------------ rebuild & reconciliation

  /** Every unit's rows of a season, recomputed (base rows rolled up to every unit above). */
  private async recompute(seasonId: string, m: EntityManager): Promise<void> {
    await m.query(`CREATE TEMP TABLE IF NOT EXISTS demand_totals_fresh (LIKE demand_totals INCLUDING DEFAULTS) ON COMMIT DROP`);
    await m.query(`TRUNCATE demand_totals_fresh`);
    for (const stage of TOTAL_STAGES) {
      const rows = await this.baseRows(stage, seasonId, m);
      if (!rows.length) continue;
      await m.query(
        `INSERT INTO demand_totals_fresh (season_id, unit_id, stage, fertilizer_type, unit_type, parent_unit_id, quintals, farmer_count, last_rebuild_at)
         SELECT $1, a.id, $2, b.type, a.type, a.parent_id, SUM(b.q), SUM(b.f), now()
         FROM unnest($3::varchar[], $4::varchar[], $5::numeric[], $6::int[]) AS b(unit_id, type, q, f)
         JOIN admin_units u ON u.id = b.unit_id
         JOIN admin_units a ON a.path @> u.path
         GROUP BY a.id, a.type, a.parent_id, b.type`,
        [seasonId, stage, rows.map(r => r.unitId), rows.map(r => r.fertilizerType), rows.map(r => r.quintals), rows.map(r => r.farmers)]
      );
    }
  }

  /**
   * Rebuild a season's totals: recompute, compare with the stored rows (the reconciliation), replace them, keep the
   * comparison and alert the system administrators when anything differed. Refreshes wait while it runs.
   */
  async rebuild(seasonId: string): Promise<DemandTotalsCheck> {
    const started = Date.now();
    return this.ds.transaction(async m => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`demand_totals:${seasonId}`]);
      await this.recompute(seasonId, m);
      // a season's first fill (new deployment, fresh database) has nothing to reconcile
      const [{ stored }] = await m.query(`SELECT count(*)::int AS stored FROM demand_totals WHERE season_id = $1`, [seasonId]);
      const diffs: Array<{ unit_id: string; stage: TotalStage; fertilizer_type: string; sq: string | null; rq: string | null; sf: number | null; rf: number | null }> = !stored ? [] : await m.query(
        `SELECT COALESCE(s.unit_id, f.unit_id) AS unit_id, COALESCE(s.stage, f.stage) AS stage, COALESCE(s.fertilizer_type, f.fertilizer_type) AS fertilizer_type,
                s.quintals AS sq, f.quintals AS rq, s.farmer_count AS sf, f.farmer_count AS rf
         FROM (SELECT * FROM demand_totals WHERE season_id = $1) s
         FULL JOIN demand_totals_fresh f ON f.unit_id = s.unit_id AND f.stage = s.stage AND f.fertilizer_type = s.fertilizer_type
         WHERE ABS(COALESCE(s.quintals, 0) - COALESCE(f.quintals, 0)) >= $2 OR COALESCE(s.farmer_count, 0) <> COALESCE(f.farmer_count, 0)
         ORDER BY 1, 2, 3`,
        [seasonId, TOLERANCE]
      );
      await m.query(`DELETE FROM demand_totals WHERE season_id = $1`, [seasonId]);
      await m.query(`INSERT INTO demand_totals SELECT * FROM demand_totals_fresh`);
      const rowCount = Number((await m.query(`SELECT count(*) AS n FROM demand_totals WHERE season_id = $1`, [seasonId]))[0].n);
      const differences: TotalsDifference[] = diffs.slice(0, MAX_STORED_DIFFERENCES).map(d => ({
        unitId: d.unit_id, stage: d.stage, fertilizerType: d.fertilizer_type, storedQtl: Number(d.sq ?? 0), recomputedQtl: Number(d.rq ?? 0),
        storedFarmers: d.sf ?? 0, recomputedFarmers: d.rf ?? 0
      }));
      const check = await m.getRepository(DemandTotalsCheck).save(m.getRepository(DemandTotalsCheck).create({
        seasonId, durationMs: Date.now() - started, rowCount, differenceCount: diffs.length, differences
      }));
      if (diffs.length) {
        await this.alerts.raise({
          severity: 'HIGH_ORANGE', title: `Demand totals mismatch in ${seasonId}`, category: 'Data Integrity',
          trigger: `${diffs.length} total(s) differed from the approved demand and were corrected by the rebuild`,
          actionRequired: 'Find which change bypassed the totals (see the reconciliation report)', sourceType: 'DEMAND_TOTALS',
          sourceId: check.id, notifyRoles: ['ADMIN'], dedupeKey: `TOTALS-MISMATCH-${seasonId}-${check.id}`
        }, m);
      }
      return check;
    });
  }

  /** Rebuild every season that has approved demand or totals. */
  async rebuildAll(): Promise<DemandTotalsCheck[]> {
    const seasons: Array<{ season_id: string }> = await this.ds.query(
      `SELECT season_id FROM demand_submissions WHERE status = 'KEBELE_APPROVED' UNION SELECT season_id FROM demand_totals ORDER BY 1`
    );
    const checks: DemandTotalsCheck[] = [];
    for (const s of seasons) checks.push(await this.rebuild(s.season_id));
    return checks;
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, { name: 'demand-totals-rebuild' })
  async nightly(): Promise<void> {
    if (!this.config.get<boolean>('schedulerEnabled')) return;
    try {
      for (const c of await this.rebuildAll()) {
        this.logger.log(`Totals ${c.seasonId}: ${c.rowCount} rows in ${c.durationMs} ms, ${c.differenceCount} difference(s)`);
      }
    } catch (err) {
      this.logger.error(`Nightly totals rebuild failed: ${(err as Error).message}`, (err as Error).stack);
    }
  }
}
