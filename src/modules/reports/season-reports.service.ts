import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { round } from '../../common/utils/helpers';
import { isNational, visibleRows } from '../../common/utils/scope';
import { ExportDocument, tableXlsx } from '../../common/utils/table-export';

/** Reports are read in Ethiopian local time so a "day" matches what people on the ground call that day. */
const TZ = 'Africa/Addis_Ababa';

/** A shipment counts as dispatched once its truck has left (or later). */
const DISPATCHED_STATUSES = ['IN_TRANSIT', 'ARRIVED', 'DELIVERED', 'CLOSED', 'DELIVERY_FAILED'];
const ON_THE_ROAD_STATUSES = ['IN_TRANSIT', 'ARRIVED'];

interface SeasonRow {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
}

interface RegionRow {
  id: string;
  name: string;
  path: string;
}

const qtlToMt = (q: number) => round(Number(q || 0) / 10, 2);
const mt = (n: number) => round(Number(n || 0), 2);
const pct = (part: number, whole: number) => (whole > 0 ? round((part / whole) * 100, 1) : null);

@Injectable()
export class SeasonReportsService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  private async season(seasonId?: string): Promise<SeasonRow> {
    const rows: SeasonRow[] = await this.ds.query(
      `SELECT id, name, starts_on::text AS "startsOn", ends_on::text AS "endsOn"
       FROM seasons WHERE ($1::varchar IS NULL AND is_current) OR id = $1 LIMIT 1`,
      [seasonId || null]
    );
    if (!rows.length) throw Errors.notFound('Season');
    return rows[0];
  }

  /** Regions the user may see (national roles see all). */
  private async regions(user: AuthUser): Promise<RegionRow[]> {
    const rows: RegionRow[] = await this.ds.query(
      `SELECT id, name, path::text AS path FROM admin_units WHERE type = 'REGION' AND active ORDER BY sort, name`
    );
    return isNational(user) ? rows : visibleRows(user, rows, r => ({ regionId: r.id, path: r.path }));
  }

  // ───────────────────────── Regional Daily Union Dispatch ─────────────────────────

  async unionDispatch(user: AuthUser, seasonId?: string, date?: string) {
    const season = await this.season(seasonId);
    if (date && (date < season.startsOn || date > season.endsOn)) {
      throw Errors.badRequest(`Date ${date} is outside ${season.name} (${season.startsOn} to ${season.endsOn})`);
    }
    const regions = await this.regions(user);
    const regionIds = regions.map(r => r.id);

    // One row per dispatched shipment to a union store in this season, with its dispatch day in local time.
    const shipments: Array<{
      regionId: string; unionId: string | null; status: string; qty: number; delivered: number; day: string; dispatchedAt: string;
    }> = regionIds.length
      ? await this.ds.query(
          `SELECT w.region_id AS "regionId", w.admin_unit_id AS "unionId", s.status,
                  COALESCE(t.qty, s.loaded_quantity, s.planned_quantity)::float AS qty,
                  COALESCE(s.delivered_quantity, 0)::float AS delivered,
                  (COALESCE(t.started, s.updated_at) AT TIME ZONE '${TZ}')::date::text AS day,
                  COALESCE(t.started, s.updated_at) AS "dispatchedAt"
           FROM shipments s
           JOIN warehouses w ON w.id = s.destination_warehouse_id AND w.kind = 'UNION_STORE'
           LEFT JOIN LATERAL (
             SELECT SUM(ts.loaded_quantity) AS qty, MIN(COALESCE(tr.actual_start_at, ts.loaded_at)) AS started
             FROM trip_shipments ts JOIN trips tr ON tr.id = ts.trip_id
             WHERE ts.shipment_id = s.id
           ) t ON true
           WHERE w.region_id = ANY($1)
             AND (s.status = ANY($2) OR (s.status = 'ON_HOLD' AND s.status_before_hold = 'IN_TRANSIT'))
             AND (COALESCE(t.started, s.updated_at) AT TIME ZONE '${TZ}')::date BETWEEN $3::date AND $4::date`,
          [regionIds, DISPATCHED_STATUSES, season.startsOn, season.endsOn]
        )
      : [];

    const unionCounts: Array<{ regionId: string; unions: number }> = regionIds.length
      ? await this.ds.query(
          `SELECT r.id AS "regionId", COUNT(u.id)::int AS unions
           FROM admin_units r JOIN admin_units u ON u.type = 'UNION' AND u.active AND u.path <@ r.path
           WHERE r.id = ANY($1) GROUP BY r.id`,
          [regionIds]
        )
      : [];

    const plan = await this.demandByRegion(season.id, regionIds, 'REGION_APPROVED');

    const inPeriod = (day: string) => (date ? day === date : true);
    const toDate = (day: string) => (date ? day <= date : true);

    const rows = regions.map(r => {
      const mine = shipments.filter(s => s.regionId === r.id);
      const period = mine.filter(s => inPeriod(s.day));
      const cumulative = mine.filter(s => toDate(s.day));
      const seasonToDateMT = mt(cumulative.reduce((a, s) => a + s.qty, 0));
      const planMT = plan.get(r.id) ?? 0;
      const last = mine.reduce<string | null>((a, s) => (!a || s.dispatchedAt > a ? s.dispatchedAt : a), null);
      return {
        regionId: r.id,
        regionName: r.name,
        unionsTotal: unionCounts.find(u => u.regionId === r.id)?.unions ?? 0,
        unionsServed: new Set(period.map(s => s.unionId).filter(Boolean)).size,
        shipments: period.length,
        dispatchedMT: mt(period.reduce((a, s) => a + s.qty, 0)),
        seasonToDateMT,
        inTransitMT: mt(cumulative.filter(s => ON_THE_ROAD_STATUSES.includes(s.status) || s.status === 'ON_HOLD').reduce((a, s) => a + s.qty, 0)),
        deliveredMT: mt(cumulative.reduce((a, s) => a + s.delivered, 0)),
        planMT: mt(planMT),
        coveragePct: pct(seasonToDateMT, planMT),
        lastDispatchAt: last ? new Date(last).toISOString() : null
      };
    });

    const sum = (k: 'dispatchedMT' | 'seasonToDateMT' | 'inTransitMT' | 'deliveredMT' | 'planMT') => mt(rows.reduce((a, r) => a + r[k], 0));
    const totals = {
      unionsTotal: rows.reduce((a, r) => a + r.unionsTotal, 0),
      unionsServed: rows.reduce((a, r) => a + r.unionsServed, 0),
      shipments: rows.reduce((a, r) => a + r.shipments, 0),
      dispatchedMT: sum('dispatchedMT'),
      seasonToDateMT: sum('seasonToDateMT'),
      inTransitMT: sum('inTransitMT'),
      deliveredMT: sum('deliveredMT'),
      planMT: sum('planMT'),
      coveragePct: pct(sum('seasonToDateMT'), sum('planMT'))
    };

    // Days of the season that have dispatches (newest first), plus today while the season is running.
    const byDay = new Map<string, { dispatchedMT: number; shipments: number }>();
    for (const s of shipments) {
      const d = byDay.get(s.day) ?? { dispatchedMT: 0, shipments: 0 };
      d.dispatchedMT += s.qty;
      d.shipments += 1;
      byDay.set(s.day, d);
    }
    const [{ today }]: Array<{ today: string }> = await this.ds.query(`SELECT (now() AT TIME ZONE '${TZ}')::date::text AS today`);
    if (today >= season.startsOn && today <= season.endsOn && !byDay.has(today)) byDay.set(today, { dispatchedMT: 0, shipments: 0 });
    const days = [...byDay.entries()]
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([day, v]) => ({ date: day, dispatchedMT: mt(v.dispatchedMT), shipments: v.shipments, isToday: day === today }));

    return {
      season: { id: season.id, name: season.name, startsOn: season.startsOn, endsOn: season.endsOn },
      date: date ?? null,
      days,
      rows,
      totals,
      generatedAt: new Date().toISOString()
    };
  }

  async unionDispatchXlsx(user: AuthUser, seasonId?: string, date?: string) {
    const r = await this.unionDispatch(user, seasonId, date);
    const period = date ? `Dispatched on ${date} (MT)` : 'Dispatched in season (MT)';
    const doc: ExportDocument = {
      title: `Regional Daily Fertilizer Union Dispatch — ${r.season.name}`,
      generatedBy: user.name,
      generatedAt: r.generatedAt,
      filters: [['Season', r.season.name], ['Day', date ?? 'Whole season']],
      definitions: [
        ['Dispatched', 'Shipments to union stores whose truck has left the origin warehouse (in transit or later)'],
        ['Season to date', date ? `Everything dispatched from ${r.season.startsOn} up to ${date}` : 'Everything dispatched this season'],
        ['Plan', 'Region-approved fertilizer demand for the season'],
        ['Coverage', 'Season-to-date dispatch as a share of the plan']
      ],
      tables: [{
        name: 'Union dispatch',
        headers: ['Region', 'Unions served', 'Unions in region', 'Shipments', period, 'Season to date (MT)', 'In transit (MT)', 'Delivered (MT)', 'Plan (MT)', 'Coverage %', 'Last dispatch'],
        rows: [
          ...r.rows.map(x => [x.regionName, x.unionsServed, x.unionsTotal, x.shipments, x.dispatchedMT, x.seasonToDateMT, x.inTransitMT, x.deliveredMT, x.planMT, x.coveragePct, x.lastDispatchAt]),
          ['TOTAL', r.totals.unionsServed, r.totals.unionsTotal, r.totals.shipments, r.totals.dispatchedMT, r.totals.seasonToDateMT, r.totals.inTransitMT, r.totals.deliveredMT, r.totals.planMT, r.totals.coveragePct, null]
        ]
      }]
    };
    const slug = r.season.id.toLowerCase();
    return { filename: `union-dispatch-${slug}${date ? `-${date}` : ''}.xlsx`, buffer: await tableXlsx(doc) };
  }

  // ───────────────────────── National Fertilizer Demand ─────────────────────────

  /** Approved demand (MT, all fertilizer types) per region at one stage. */
  private async demandByRegion(seasonId: string, regionIds: string[], stage: string): Promise<Map<string, number>> {
    if (!regionIds.length) return new Map();
    const rows: Array<{ unitId: string; quintals: string }> = await this.ds.query(
      `SELECT unit_id AS "unitId", quintals FROM demand_totals
       WHERE season_id = $1 AND stage = $2 AND fertilizer_type = 'ALL' AND unit_id = ANY($3)`,
      [seasonId, stage, regionIds]
    );
    return new Map(rows.map(r => [r.unitId, qtlToMt(Number(r.quintals))]));
  }

  async fertilizerDemand(user: AuthUser, seasonId?: string) {
    const season = await this.season(seasonId);
    const regions = await this.regions(user);
    const regionIds = regions.map(r => r.id);

    // Stage totals per region and fertilizer type (kept up to date by the demand workflow).
    const totals: Array<{ unitId: string; stage: string; type: string; quintals: string; farmers: number }> = regionIds.length
      ? await this.ds.query(
          `SELECT unit_id AS "unitId", stage, fertilizer_type AS type, quintals, farmer_count AS farmers
           FROM demand_totals WHERE season_id = $1 AND unit_id = ANY($2)`,
          [season.id, regionIds]
        )
      : [];

    // Requested demand straight from farmer submissions (everything sent in, not drafts).
    const requested: Array<{ regionId: string; quintals: string; farmers: string; submissions: string }> = regionIds.length
      ? await this.ds.query(
          `SELECT r.id AS "regionId", SUM(dl.requested_qtl) AS quintals,
                  COUNT(DISTINCT ds.farmer_id) AS farmers, COUNT(DISTINCT ds.id) AS submissions
           FROM demand_submissions ds
           JOIN demand_lines dl ON dl.submission_id = ds.id
           JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
           JOIN admin_units u ON u.id = ds.admin_unit_id
           JOIN admin_units r ON r.type = 'REGION' AND u.path <@ r.path
           WHERE ds.season_id = $1 AND ds.status <> 'DRAFT' AND r.id = ANY($2)
           GROUP BY r.id`,
          [season.id, regionIds]
        )
      : [];

    const typeNames: Array<{ code: string; name: string }> = await this.ds.query(`SELECT code, name FROM fertilizer_types`);
    const typeLabel = (t: string) => {
      const hit = typeNames.find(x => x.code === t || x.code === t.replace(/_/g, ''));
      return hit ? hit.code : t.replace(/_/g, ' ');
    };

    const fertilizerTypes = [...new Set(totals.filter(t => t.type !== 'ALL').map(t => t.type))].sort();
    const stageMT = (regionId: string, stage: string, type = 'ALL') =>
      qtlToMt(Number(totals.find(t => t.unitId === regionId && t.stage === stage && t.type === type)?.quintals ?? 0));

    const rows = regions.map(r => {
      const req = requested.find(q => q.regionId === r.id);
      const kebeleMT = stageMT(r.id, 'KEBELE_APPROVED');
      const regionMT = stageMT(r.id, 'REGION_APPROVED');
      return {
        regionId: r.id,
        regionName: r.name,
        farmers: Number(req?.farmers ?? 0),
        submissions: Number(req?.submissions ?? 0),
        requestedMT: qtlToMt(Number(req?.quintals ?? 0)),
        byType: Object.fromEntries(fertilizerTypes.map(t => [t, stageMT(r.id, 'KEBELE_APPROVED', t)])),
        kebeleApprovedMT: kebeleMT,
        woredaApprovedMT: stageMT(r.id, 'WOREDA_APPROVED'),
        zoneApprovedMT: stageMT(r.id, 'ZONE_APPROVED'),
        regionApprovedMT: regionMT,
        signoffPct: pct(regionMT, kebeleMT)
      };
    });

    const sum = (pick: (r: (typeof rows)[number]) => number) => mt(rows.reduce((a, r) => a + pick(r), 0));
    const totalsOut = {
      farmers: rows.reduce((a, r) => a + r.farmers, 0),
      submissions: rows.reduce((a, r) => a + r.submissions, 0),
      requestedMT: sum(r => r.requestedMT),
      byType: Object.fromEntries(fertilizerTypes.map(t => [t, sum(r => r.byType[t] ?? 0)])),
      kebeleApprovedMT: sum(r => r.kebeleApprovedMT),
      woredaApprovedMT: sum(r => r.woredaApprovedMT),
      zoneApprovedMT: sum(r => r.zoneApprovedMT),
      regionApprovedMT: sum(r => r.regionApprovedMT),
      signoffPct: pct(sum(r => r.regionApprovedMT), sum(r => r.kebeleApprovedMT))
    };

    return {
      season: { id: season.id, name: season.name, startsOn: season.startsOn, endsOn: season.endsOn },
      fertilizerTypes: fertilizerTypes.map(code => ({ code, label: typeLabel(code) })),
      rows,
      totals: totalsOut,
      generatedAt: new Date().toISOString()
    };
  }

  async fertilizerDemandXlsx(user: AuthUser, seasonId?: string) {
    const r = await this.fertilizerDemand(user, seasonId);
    const typeHeaders = r.fertilizerTypes.map(t => `${t.label} approved (MT)`);
    const doc: ExportDocument = {
      title: `National Fertilizer Demand — ${r.season.name}`,
      generatedBy: user.name,
      generatedAt: r.generatedAt,
      filters: [['Season', r.season.name]],
      definitions: [
        ['Requested', 'Fertilizer requested in farmer demand submissions (drafts excluded)'],
        ['Kebele / Woreda / Zone / Region approved', 'Approved demand that has passed each level of the approval chain'],
        ['Sign-off', 'Region-approved demand as a share of kebele-approved demand']
      ],
      tables: [{
        name: 'Fertilizer demand',
        headers: ['Region', 'Farmers', 'Requested (MT)', ...typeHeaders, 'Kebele approved (MT)', 'Woreda approved (MT)', 'Zone approved (MT)', 'Region approved (MT)', 'Sign-off %'],
        rows: [
          ...r.rows.map(x => [x.regionName, x.farmers, x.requestedMT, ...r.fertilizerTypes.map(t => x.byType[t.code] ?? 0),
            x.kebeleApprovedMT, x.woredaApprovedMT, x.zoneApprovedMT, x.regionApprovedMT, x.signoffPct]),
          ['TOTAL', r.totals.farmers, r.totals.requestedMT, ...r.fertilizerTypes.map(t => r.totals.byType[t.code] ?? 0),
            r.totals.kebeleApprovedMT, r.totals.woredaApprovedMT, r.totals.zoneApprovedMT, r.totals.regionApprovedMT, r.totals.signoffPct]
        ]
      }]
    };
    return { filename: `fertilizer-demand-${r.season.id.toLowerCase()}.xlsx`, buffer: await tableXlsx(doc) };
  }
}
