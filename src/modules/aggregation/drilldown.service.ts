import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { roundTo } from '../../common/utils/decimal';
import { Errors } from '../../common/utils/errors';
import { assertInScope, assertUnitVisible, isNational, pathWithin, unitVisible } from '../../common/utils/scope';
import { COUNTRY_UNIT_ID } from '../admin-units/admin-unit-backfill';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { AdminUnit } from '../admin-units/entities/admin-unit.entity';
import { SeasonsService } from '../seasons/seasons.service';
import { DrilldownChildDto, DrilldownDto, DrilldownQueryDto, DemandReconciliationDto, RequestGroupDto, TypeTotalDto } from './dto/drilldown.dto';
import { ALL_TYPES, DemandTotal, DemandTotalsCheck, TOTAL_STAGES, TotalStage } from './entities/demand-total.entity';

const mt = (qtl: number) => roundTo(qtl / 10, 3);
const levelOf = (u: AdminUnit) => (u.type === 'COUNTRY' ? 'NATIONAL' : u.type);

/**
 * Drill-down National → Region → Zone → Woreda → Kebele → Farmer (REQ-INT-006, REQ-1.2-002) read from demand_totals
 * only (the child units from admin_units); the farmer level reads the season's demand lines. A unit is visible when it
 * is inside the user's area or contains it (roll-up view); the farmer level needs the kebele inside the user's area.
 * Children outside the user's branch are left out, so field roles see only their own region at national level
 * (decision #4). Quantities in quintals and MT (decision P4).
 */
@Injectable()
export class DrilldownService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly adminUnits: AdminUnitsService,
    private readonly seasons: SeasonsService
  ) {}

  async drilldown(user: AuthUser, q: DrilldownQueryDto): Promise<DrilldownDto> {
    const national = !q.level || q.level === 'NATIONAL';
    if (!national && !q.id) throw Errors.badRequest('id is required below NATIONAL level');
    const unit = await this.adminUnits.byId(national ? COUNTRY_UNIT_ID : q.id!);
    const ref = await this.adminUnits.unitRef(unit);
    if (unit.type === 'KEBELE') assertInScope(user, ref, 'kebele');
    else if (unit.id !== COUNTRY_UNIT_ID) assertUnitVisible(user, ref);
    const seasonId = await this.seasonOf(q.seasonId);
    const stage = (q.stage ?? 'KEBELE_APPROVED') as TotalStage;
    const type = q.type ?? null;

    const rows = await this.ds.getRepository(DemandTotal).find({ where: { seasonId, unitId: unit.id } });
    const at = (s: TotalStage, t = ALL_TYPES) => rows.find(r => r.stage === s && r.fertilizerType === t);
    const shown = at(stage, type ?? ALL_TYPES);
    const byType: TypeTotalDto[] = rows.filter(r => r.stage === stage && r.fertilizerType !== ALL_TYPES)
      .sort((a, b) => a.fertilizerType.localeCompare(b.fertilizerType))
      .map(r => ({ fertilizerType: r.fertilizerType, quintals: r.quintals, mt: mt(r.quintals), farmers: r.farmerCount }));
    const stages = Object.fromEntries(TOTAL_STAGES.map(s => {
      const r = at(s);
      return [s, { quintals: r?.quintals ?? 0, mt: mt(r?.quintals ?? 0), farmers: r?.farmerCount ?? 0 }];
    }));
    const times = (k: 'lastEventAt' | 'lastRebuildAt') => rows.map(r => r[k]).filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0] ?? null;

    const base = {
      level: levelOf(unit),
      unit: { id: unit.id, name: unit.name, type: unit.type },
      seasonId,
      stage,
      fertilizerType: type,
      breadcrumb: [...(await this.adminUnits.ancestors(unit)), unit].map(u => ({ level: levelOf(u), id: u.id, name: u.name })),
      totals: { quintals: shown?.quintals ?? 0, mt: mt(shown?.quintals ?? 0), farmers: shown?.farmerCount ?? 0, byType },
      stages,
      lastEventAt: times('lastEventAt'),
      lastRebuildAt: times('lastRebuildAt')
    };
    if (unit.type === 'KEBELE') return { ...base, ...(await this.farmers(unit.id, seasonId, type, q.page ?? 1, q.pageSize ?? 50)) };
    return { ...base, childLevel: 'UNIT', children: await this.childUnits(user, unit, seasonId, stage, type) };
  }

  private async childUnits(user: AuthUser, unit: AdminUnit, seasonId: string, stage: TotalStage, type: string | null): Promise<DrilldownChildDto[]> {
    const children = (await this.adminUnits.children(unit.id)).filter(c => c.active);
    const visible: AdminUnit[] = [];
    for (const c of children) if (isNational(user) || unitVisible(user, (await this.adminUnits.unitRef(c))!)) visible.push(c);
    if (!visible.length) return [];
    const rows = await this.ds.getRepository(DemandTotal).find({ where: { seasonId, parentUnitId: unit.id } });
    const grand: Array<{ parent_id: string }> = await this.ds.query(
      `SELECT DISTINCT parent_id FROM admin_units WHERE parent_id = ANY($1) AND active`, [visible.map(c => c.id)]
    );
    const withChildren = new Set(grand.map(g => g.parent_id));
    return visible.map(c => {
      const mine = rows.filter(r => r.unitId === c.id);
      const pick = (s: TotalStage, t: string) => mine.find(r => r.stage === s && r.fertilizerType === t);
      const shown = pick(stage, type ?? ALL_TYPES);
      const stageQtl = Object.fromEntries(TOTAL_STAGES.map(s => [s, pick(s, ALL_TYPES)?.quintals ?? 0]));
      const furthest = [...TOTAL_STAGES].reverse().find(s => stageQtl[s] > 0) ?? null;
      return {
        level: c.type, id: c.id, name: c.name,
        quintals: shown?.quintals ?? 0, mt: mt(shown?.quintals ?? 0), farmers: shown?.farmerCount ?? 0,
        byType: Object.fromEntries(mine.filter(r => r.stage === stage && r.fertilizerType !== ALL_TYPES).map(r => [r.fertilizerType, r.quintals])),
        stages: stageQtl, stage: furthest, hasChildren: withChildren.has(c.id)
      };
    });
  }

  /** The kebele's farmers with their request for the season (every status; only kebele-approved ones are counted). */
  private async farmers(kebeleId: string, seasonId: string, type: string | null, page: number, pageSize: number) {
    const params = [kebeleId, seasonId];
    const [{ n }] = await this.ds.query(
      `SELECT count(*)::int AS n FROM demand_submissions ds JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
       WHERE ds.admin_unit_id = $1 AND ds.season_id = $2`, params
    );
    const safePage = Math.max(1, Math.floor(page));
    const rows: Array<{ farmer_id: string; name: string; submission_id: string; status: string; lines: Array<{ t: string; req: string; appr: string | null; st: string | null }> }> =
      await this.ds.query(
        `SELECT f.id AS farmer_id, f.name, ds.id AS submission_id, ds.status,
                COALESCE(json_agg(json_build_object('t', dl.fertilizer_type, 'req', dl.requested_qtl, 'appr', dl.approved_qtl, 'st', dl.status))
                         FILTER (WHERE dl.id IS NOT NULL), '[]') AS lines
         FROM demand_submissions ds
         JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
         LEFT JOIN demand_lines dl ON dl.submission_id = ds.id
         WHERE ds.admin_unit_id = $1 AND ds.season_id = $2
         GROUP BY f.id, f.name, ds.id, ds.status
         ORDER BY f.name, f.id
         LIMIT $3 OFFSET $4`,
        [...params, pageSize, (safePage - 1) * pageSize]
      );
    const children: DrilldownChildDto[] = rows.map(r => {
      const counted = r.status === 'KEBELE_APPROVED';
      const lines = r.lines.filter(l => !type || l.t === type);
      const approved = Object.fromEntries(lines.filter(l => l.st !== 'REVISION_REQUESTED').map(l => [l.t, counted ? Number(l.appr ?? 0) : 0]));
      const quintals = roundTo(Object.values(approved).reduce((s, x) => s + x, 0), 2);
      return {
        level: 'FARMER', id: r.farmer_id, name: r.name, quintals, mt: mt(quintals), farmers: 1, byType: approved,
        submissionId: r.submission_id, status: r.status, counted,
        requestedQtl: roundTo(lines.reduce((s, l) => s + Number(l.req), 0), 2)
      };
    });
    return { childLevel: 'FARMER', children, totalChildren: n, page: safePage, pageSize };
  }

  // ------------------------------------------------------------------ reconciliation

  /** What the totals include (kebele-approved requests) and leave out, inside a unit, and the latest nightly check. */
  async reconciliation(user: AuthUser, q: { unitId?: string; seasonId?: string }): Promise<DemandReconciliationDto> {
    const unitId = q.unitId || (isNational(user) ? COUNTRY_UNIT_ID : user.adminUnitId || user.kebeleId || user.woredaId || user.zoneId || user.regionId);
    if (!unitId) throw Errors.badRequest('unitId is required');
    const unit = await this.adminUnits.byId(unitId);
    if (unit.id !== COUNTRY_UNIT_ID) assertUnitVisible(user, await this.adminUnits.unitRef(unit));
    const seasonId = await this.seasonOf(q.seasonId);

    const groups: Array<{ reason: string; requests: number; requested: string; approved: string }> = await this.ds.query(
      `SELECT CASE WHEN f.deleted THEN 'FARMER_DELETED' ELSE ds.status END AS reason, count(DISTINCT ds.id)::int AS requests,
              COALESCE(SUM(dl.requested_qtl), 0) AS requested,
              COALESCE(SUM(dl.approved_qtl) FILTER (WHERE dl.status IS DISTINCT FROM 'REVISION_REQUESTED'
                        AND ds.status IN ('KEBELE_APPROVED', 'PARTIALLY_APPROVED')), 0) AS approved
       FROM demand_submissions ds
       JOIN farmers f ON f.id = ds.farmer_id
       JOIN admin_units u ON u.id = ds.admin_unit_id AND u.path <@ $1::ltree
       LEFT JOIN demand_lines dl ON dl.submission_id = ds.id
       WHERE ds.season_id = $2
       GROUP BY 1 ORDER BY 1`,
      [unit.path, seasonId]
    );
    const toGroup = (g: (typeof groups)[number]): RequestGroupDto => ({
      reason: g.reason, requests: g.requests, requestedQtl: roundTo(Number(g.requested), 2), approvedQtl: roundTo(Number(g.approved), 2)
    });
    const included = groups.find(g => g.reason === 'KEBELE_APPROVED');
    const total = await this.ds.getRepository(DemandTotal).findOne({ where: { seasonId, unitId: unit.id, stage: 'KEBELE_APPROVED', fertilizerType: ALL_TYPES } });
    const includedDto = included ? toGroup(included) : { reason: 'KEBELE_APPROVED', requests: 0, requestedQtl: 0, approvedQtl: 0 };
    const totalQtl = total?.quintals ?? 0;

    const check = await this.ds.getRepository(DemandTotalsCheck).findOne({ where: { seasonId }, order: { runAt: 'DESC', id: 'DESC' } });
    let lastCheck: DemandReconciliationDto['lastCheck'] = null;
    if (check) {
      const inside = new Set(check.differences.length
        ? (await this.adminUnits.byIds([...new Set(check.differences.map(d => d.unitId))])).filter(u => pathWithin(u.path, unit.path)).map(u => u.id)
        : []);
      lastCheck = {
        runAt: check.runAt, durationMs: check.durationMs, rowCount: check.rowCount, differenceCount: check.differenceCount,
        differences: check.differences.filter(d => inside.has(d.unitId))
      };
    }
    return {
      unitId: unit.id, unitName: unit.name, seasonId, included: includedDto,
      excluded: groups.filter(g => g.reason !== 'KEBELE_APPROVED').map(toGroup),
      totalQtl, matches: Math.abs(totalQtl - includedDto.approvedQtl) < 0.005, lastCheck
    };
  }

  private async seasonOf(seasonId?: string): Promise<string> {
    if (seasonId) return (await this.seasons.byId(seasonId)).id;
    const current = await this.seasons.current();
    if (!current) throw Errors.badRequest('No current season; pass seasonId');
    return current.id;
  }
}
