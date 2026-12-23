import { DEMAND_DEFINITIONS } from '../../common/constants/demand-definitions';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { roundTo } from '../../common/utils/decimal';
import { nowStamp } from '../../common/utils/helpers';
import {
  exportRowCount, renderTableExport, TABLE_EXPORT_LIMITS, TABLE_EXPORT_TYPES, type ExportDocument, type TableExportFormat
} from '../../common/utils/table-export';
import { Errors } from '../../common/utils/errors';
import { assertInScope, assertUnitVisible, isNational, pathWithin, scopeUnitId, unitVisible } from '../../common/utils/scope';
import { COUNTRY_UNIT_ID } from '../admin-units/admin-unit-backfill';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { AdminUnit } from '../admin-units/entities/admin-unit.entity';
import { DemandDocument, DocumentSignature } from '../national/entities/demand-document.entities';
import { SeasonsService } from '../seasons/seasons.service';
import { AllocationCardDto, DrilldownChildDto, DrilldownDto, StageCardDto, DrilldownQueryDto, DemandReconciliationDto, RequestGroupDto, TypeTotalDto } from './dto/drilldown.dto';

import { ALL_TYPES, DemandTotal, DemandTotalsCheck, TOTAL_STAGES, TotalStage } from './entities/demand-total.entity';

const mt = (qtl: number) => roundTo(qtl / 10, 3);
/** The unit type each approval stage belongs to (a unit's own stage and the stage the level above gives it). */
const LADDER: Record<string, { own: TotalStage; next: TotalStage | null }> = {
  KEBELE: { own: 'KEBELE_APPROVED', next: 'WOREDA_APPROVED' },
  WOREDA: { own: 'WOREDA_APPROVED', next: 'ZONE_APPROVED' },
  SPECIAL_WOREDA: { own: 'WOREDA_APPROVED', next: 'ZONE_APPROVED' },
  ZONE: { own: 'ZONE_APPROVED', next: 'REGION_APPROVED' },
  CITY_ADMIN: { own: 'ZONE_APPROVED', next: 'REGION_APPROVED' },
  REGION: { own: 'REGION_APPROVED', next: null },
  COUNTRY: { own: 'REGION_APPROVED', next: null }
};
/** The package level whose approval produces a stage, with the admin-unit types of that level. */
const DECIDED_PACKAGES: Record<Exclude<TotalStage, 'KEBELE_APPROVED'>, { packageType: string; unitTypes: string[] }> = {
  WOREDA_APPROVED: { packageType: 'KEBELE', unitTypes: ['KEBELE'] },
  ZONE_APPROVED: { packageType: 'WOREDA', unitTypes: ['WOREDA', 'SPECIAL_WOREDA'] },
  REGION_APPROVED: { packageType: 'ZONE', unitTypes: ['ZONE', 'CITY_ADMIN'] }
};
const levelOf = (u: AdminUnit) => (u.type === 'COUNTRY' ? 'NATIONAL' : u.type);

@Injectable()
export class DrilldownService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly adminUnits: AdminUnitsService,
    private readonly seasons: SeasonsService
  ) {}

  async exportLevel(user: AuthUser, q: DrilldownQueryDto, format: TableExportFormat) {
    const limit = TABLE_EXPORT_LIMITS[format];
    const d = await this.drilldown(user, { ...q, page: 1 }, limit + 1);
    if (d.children.length > limit) throw Errors.unprocessable(`More than ${limit} rows: choose a lower level or a fertilizer type, or export as Excel`);
    const types = [...new Set([...d.totals.byType.map(b => b.fertilizerType), ...d.children.flatMap(c => Object.keys(c.byType))])].sort();
    const farmers = d.childLevel === 'FARMER';
    const doc: ExportDocument = {
      title: `EFMIS demand: ${d.unit.name} (${d.seasonId})`,
      generatedBy: user.name,
      generatedAt: nowStamp(),
      filters: [
        ['Unit', `${d.breadcrumb.map(b => b.name).join(' > ')}`], ['Season', d.seasonId], ['Stage', d.stage], ...(d.fertilizerType ? [['Fertilizer', d.fertilizerType] as [string, string]] : [])
      ],
      definitions: DEMAND_DEFINITIONS,
      tables: [
        {
          name: 'Totals',
          headers: ['Fertilizer', 'Quintals', 'MT', 'Farmers'],
          rows: [...d.totals.byType.map(b => [b.fertilizerType, b.quintals, b.mt, b.farmers]), ['All', d.totals.quintals, d.totals.mt, d.totals.farmers]]
        },
        {
          name: farmers ? 'Farmers' : 'Next level',
          headers: farmers
            ? ['Farmer ID', 'Farmer', 'Request', 'Status', 'Counted', 'Requested (qtl)', 'Approved (qtl)', ...types.map(t => `${t} (qtl)`)]
            : ['Unit ID', 'Unit', 'Type', 'Quintals', 'MT', 'Farmers', ...types.map(t => `${t} (qtl)`), 'Furthest stage'],
          rows: d.children.map(c => farmers
            ? [c.id, c.name, c.submissionId, c.status, c.counted ? 'yes' : 'no', c.requestedQtl, c.quintals, ...types.map(t => c.byType[t] ?? 0)]
            : [c.id, c.name, c.level, c.quintals, c.mt, c.farmers, ...types.map(t => c.byType[t] ?? 0), c.stage ?? ''])
        }
      ]
    };
    return {
      body: await renderTableExport(doc, format),
      type: TABLE_EXPORT_TYPES[format],
      fileName: `efmis-demand-${d.unit.id}-${d.seasonId}-${d.stage}.${format}`,
      rows: exportRowCount(doc),
      unitId: d.unit.id,
      level: d.level
    };
  }

  private startUnit(user: AuthUser, q: DrilldownQueryDto): string {
    if (q.level && q.level !== 'NATIONAL') {
      if (!q.id) throw Errors.badRequest('id is required below NATIONAL level');
      return q.id;
    }
    if (isNational(user)) return COUNTRY_UNIT_ID;
    return (user.adminUnitId !== undefined ? user.adminUnitId : scopeUnitId(user.role, user)) ?? COUNTRY_UNIT_ID;
  }

  async drilldown(user: AuthUser, q: DrilldownQueryDto, farmerPageSize?: number): Promise<DrilldownDto> {
    const unit = await this.adminUnits.byId(this.startUnit(user, q));
    const ref = await this.adminUnits.unitRef(unit);
    if (unit.type === 'KEBELE') assertInScope(user, ref, 'kebele');
    else if (unit.id !== COUNTRY_UNIT_ID) assertUnitVisible(user, ref);
    const seasonId = await this.seasonOf(q.seasonId);
    const stage = (q.stage === 'OWN' ? (LADDER[unit.type] ?? LADDER.COUNTRY).own : (q.stage ?? 'KEBELE_APPROVED')) as TotalStage;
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
    const cards = await this.stageCards(unit, seasonId, type, at);
    const allocation = await this.allocationOf(unit, seasonId, type);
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
      cards,
      allocation,
      lastEventAt: times('lastEventAt'),
      lastRebuildAt: times('lastRebuildAt')
    };
    if (unit.type === 'KEBELE') return { ...base, ...(await this.farmers(unit.id, seasonId, type, q.page ?? 1, farmerPageSize ?? q.pageSize ?? 50)) };
    return { ...base, childLevel: 'UNIT', children: await this.childUnits(user, unit, seasonId, stage, type) };
  }

  /** The unit's own approval and the next level's: quantity, how far the approval is, and who did it. */
  private async stageCards(unit: AdminUnit, seasonId: string, type: string | null, at: (s: TotalStage, t?: string) => DemandTotal | undefined): Promise<StageCardDto[]> {
    const ladder = LADDER[unit.type] ?? LADDER.COUNTRY;
    const figures = (s: TotalStage) => {
      const r = at(s, type ?? ALL_TYPES);
      return { quintals: r?.quintals ?? 0, mt: mt(r?.quintals ?? 0), farmers: r?.farmerCount ?? 0 };
    };
    const stages: Array<[TotalStage, 'OWN' | 'NEXT']> = [[ladder.own, 'OWN'], ...(ladder.next ? [[ladder.next, 'NEXT'] as [TotalStage, 'NEXT']] : [])];
    const cards: StageCardDto[] = await Promise.all(stages.map(async ([stage, role]) => ({ stage, role, ...figures(stage), ...(await this.approvalOf(unit, seasonId, stage)) })));
    // Above the region, the next level is the Ministry signing the national demand document
    if (!ladder.next) cards.push(await this.moaCard(unit, seasonId, type, figures('REGION_APPROVED')));
    return cards;
  }

  /**
   * The Ministry's approval: the season's latest national demand document. FINAL (every signature in) is approved,
   * SIGNING is waiting and REJECTED is returned. The quantity is what the signed document holds for the unit
   * (the document has no split by type per region, so with a type filter the region-approved figure is shown).
   */
  private async moaCard(unit: AdminUnit, seasonId: string, type: string | null, regionFigures: { quintals: number; mt: number; farmers: number }): Promise<StageCardDto> {
    const season = await this.seasons.byId(seasonId);
    const doc = await this.ds.getRepository(DemandDocument).findOne({ where: { season: In([season.name, season.id]) }, order: { createdAt: 'DESC' } });
    const signatures = doc ? await this.ds.getRepository(DocumentSignature).find({ where: { documentId: doc.id }, order: { step: 'ASC' } }) : [];
    const signed = signatures.filter(s => s.status === 'SIGNED');
    const last = [...signatures].reverse().find(s => s.status !== 'PENDING');
    const state = !doc ? 'NOT_SUBMITTED' : doc.status === 'FINAL' ? 'APPROVED' : doc.status === 'REJECTED' ? 'RETURNED' : 'WAITING';

    let quintals = state === 'APPROVED' ? regionFigures.quintals : 0;
    if (state === 'APPROVED' && !type) {
      const content = doc!.content ?? {};
      const docMt = unit.id === COUNTRY_UNIT_ID
        ? Number(content.nationalDemand?.grossMT)
        : Number((content.regionalBreakdown ?? []).find((r: { id: string }) => r.id === unit.id)?.demandMT);
      if (Number.isFinite(docMt)) quintals = roundTo(docMt * 10, 2);
    }
    return {
      stage: 'MOA_APPROVED', role: 'NEXT', quintals, mt: mt(quintals), farmers: state === 'APPROVED' ? regionFigures.farmers : 0,
      state, done: signed.length, total: signatures.length, by: last?.signerName ?? null,
      at: doc?.finalizedAt ? new Date(doc.finalizedAt) : last?.signedAt ? new Date(last.signedAt) : null
    };
  }

  /**
   * The quota allocated to the unit this season: its own allocation (latest version), or at country level the regions'.
   * Allocations store the season by name ("Meher 2026"), so both the name and the id are matched.
   */
  private async allocationOf(unit: AdminUnit, seasonId: string, type: string | null): Promise<AllocationCardDto | null> {
    const season = await this.seasons.byId(seasonId);
    const country = unit.id === COUNTRY_UNIT_ID;
    const rows: Array<{ npsb: number; urea: number; other: number; received: number; status: string }> = await this.ds.query(
      `SELECT DISTINCT ON (COALESCE(unit_id, id)) npsb_mt AS npsb, urea_mt AS urea, other_mt AS other, received_mt AS received, status
         FROM quota_allocations
        WHERE season IN ($1, $2) AND ${country ? `level = 'REGION'` : 'unit_id = $3'}
        ORDER BY COALESCE(unit_id, id), version DESC, created_at DESC`,
      country ? [season.name, season.id] : [season.name, season.id, unit.id]
    );
    if (!rows.length) return null;
    const sum = (k: 'npsb' | 'urea' | 'other' | 'received') => roundTo(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0), 3);
    const npsbMt = sum('npsb');
    const ureaMt = sum('urea');
    const otherMt = sum('other');
    const forType = !type ? npsbMt + ureaMt + otherMt : /^NPS/i.test(type) ? npsbMt : /^UREA$/i.test(type) ? ureaMt : otherMt;
    const mtTotal = roundTo(forType, 3);
    return { mt: mtTotal, quintals: roundTo(mtTotal * 10, 2), npsbMt, ureaMt, otherMt, receivedMt: sum('received'), status: rows[0].status, count: rows.length };
  }

  private async approvalOf(unit: AdminUnit, seasonId: string, stage: TotalStage): Promise<Pick<StageCardDto, 'state' | 'done' | 'total' | 'by' | 'at' | 'auto'>> {
    if (stage === 'KEBELE_APPROVED') {
      const [row] = await this.ds.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE ds.status = 'KEBELE_APPROVED')::int AS done
         FROM demand_submissions ds JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
         JOIN admin_units u ON u.id = ds.admin_unit_id AND u.path <@ $1::ltree
         WHERE ds.season_id = $2`, [unit.path, seasonId]
      );
      const [sent] = await this.ds.query(
        `SELECT p.submitted_at AS at, p.auto_submitted AS auto, x.full_name AS by
         FROM demand_packages p JOIN admin_units u ON u.id = p.admin_unit_id AND u.path <@ $1::ltree
         LEFT JOIN users x ON x.id = p.submitted_by
         WHERE p.season_id = $2 AND p.unit_type = 'KEBELE' AND p.status <> 'OPEN' AND p.submitted_at IS NOT NULL
         ORDER BY p.submitted_at DESC LIMIT 1`, [unit.path, seasonId]
      );
      const state = !row.total || !row.done ? 'WAITING' : row.done === row.total ? 'APPROVED' : 'PARTIAL';
      return { state, done: row.done, total: row.total, by: sent?.by ?? null, at: sent?.at ?? null, auto: sent?.auto ?? false };
    }
    const { packageType, unitTypes } = DECIDED_PACKAGES[stage];
    const [row] = await this.ds.query(
      `WITH latest AS (
         SELECT DISTINCT ON (p.admin_unit_id) p.status FROM demand_packages p
         JOIN admin_units u ON u.id = p.admin_unit_id AND u.path <@ $1::ltree
         WHERE p.season_id = $2 AND p.unit_type = $3 AND p.status <> 'OPEN'
         ORDER BY p.admin_unit_id, p.revision DESC)
       SELECT (SELECT count(DISTINCT p.admin_unit_id)::int FROM demand_packages p JOIN admin_units u ON u.id = p.admin_unit_id AND u.path <@ $1::ltree
               WHERE p.season_id = $2 AND p.unit_type = $3 AND u.active AND u.type = ANY($4)) AS total,
              count(*) FILTER (WHERE status = 'APPROVED')::int AS done,
              count(*) FILTER (WHERE status = 'RETURNED')::int AS returned,
              count(*)::int AS sent
       FROM latest`, [unit.path, seasonId, packageType, unitTypes]
    );
    const [last] = await this.ds.query(
      `SELECT p.decided_at AS at, x.full_name AS by FROM demand_packages p
       JOIN admin_units u ON u.id = p.admin_unit_id AND u.path <@ $1::ltree
       LEFT JOIN users x ON x.id = p.decided_by
       WHERE p.season_id = $2 AND p.unit_type = $3 AND p.status = 'APPROVED' AND p.decided_at IS NOT NULL
       ORDER BY p.decided_at DESC LIMIT 1`, [unit.path, seasonId, packageType]
    );
    const total = Math.max(row.total, row.sent);
    const state = !row.sent ? 'NOT_SUBMITTED' : row.done >= total ? 'APPROVED' : row.done > 0 ? 'PARTIAL' : row.returned > 0 ? 'RETURNED' : 'WAITING';
    return { state, done: row.done, total, by: last?.by ?? null, at: last?.at ?? null };
  }

  private async childUnits(user: AuthUser, unit: AdminUnit, seasonId: string, stage: TotalStage, type: string | null): Promise<DrilldownChildDto[]> {
    // Unions only deliver fertilizer; they never carry demand, so they are left out of the demand breakdown.
    const children = (await this.adminUnits.children(unit.id)).filter(c => c.active && c.type !== 'UNION');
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
