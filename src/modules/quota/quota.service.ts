import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { QuotaAllocation, QuotaAmendment } from './entities/quota.entities';
import { RULES } from '../../common/constants/rules';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { fmtMT, round, shortId, stamp } from '../../common/utils/helpers';
import { assertInScope, assertUnitVisible, isNational, UnitRef, unitVisible } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { ltreeLabel } from '../admin-units/admin-unit-backfill';
import { AuditService } from '../audit/audit.service';
import { SignaturesService } from '../signatures/signatures.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AlertsService } from '../alerts/alerts.service';
import { AmendmentDecisionDto, BulkCreateChildAllocationsDto, CreateAmendmentDto, CreateChildAllocationDto, DeliveryUpdateDto } from './dto/quota.dto';

export const LEVEL_ORDER = ['REGION', 'ZONE', 'WOREDA', 'KEBELE', 'PC'];
export const LEVEL_RANK: Record<string, number> = { PC: 0, KEBELE: 1, WOREDA: 2, ZONE: 3, REGION: 4, MOA: 5, ADMIN: 6 };
const OWNER_ROLE: Record<string, string> = { REGION: 'REGION', ZONE: 'ZONE', WOREDA: 'WOREDA', KEBELE: 'KEBELE' };
const APPROVED_LABEL: Record<string, string> = { ZONE: 'Zone Signed', WOREDA: 'Woreda Signed', KEBELE: 'Kebele Signed', PC: 'Scheduled Dispatch', REGION: 'Region Signed' };

export interface AllocationFilter {
  level?: string;
  parentId?: string;
  regionId?: string;
  status?: string;
  season?: string;
}

@Injectable()
export class QuotaService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(QuotaAllocation) readonly allocations: Repository<QuotaAllocation>,
    @InjectRepository(QuotaAmendment) private readonly amendments: Repository<QuotaAmendment>,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
    private readonly notifications: NotificationsService,
    private readonly alerts: AlertsService,
    private readonly adminUnits: AdminUnitsService
  ) {}

  allocationToFrontend(a: QuotaAllocation, lang: string = 'en', user?: AuthUser): any {
    const total = a.npsbMt + a.ureaMt + a.otherMt;
    const qtl = (mt: number) => (a.level === 'PC' ? ` (${Math.round(mt * 10).toLocaleString('en-US')} Qtl)` : '');
    const hideSource = user && ['PC', 'UNION'].includes(user.role);
    return {
      id: a.id, level: a.level, parentId: a.parentId, regionId: a.regionId, unitId: a.unitId,
      name: lang === 'am' && a.recipientNameAm ? a.recipientNameAm : a.recipientName,
      nameEn: a.recipientName, nameAm: a.recipientNameAm,
      season: a.season,
      npsb: `${Math.round(a.npsbMt).toLocaleString('en-US')} MT${qtl(a.npsbMt)}`,
      urea: `${Math.round(a.ureaMt).toLocaleString('en-US')} MT${qtl(a.ureaMt)}`,
      npsbMT: a.npsbMt, ureaMT: a.ureaMt, otherMT: a.otherMt, totalMT: total,
      quintals: { npsb: Math.round(a.npsbMt * 10), urea: Math.round(a.ureaMt * 10) },
      bags50kg: { npsb: Math.round(a.npsbMt * 20), urea: Math.round(a.ureaMt * 20) },
      source: hideSource ? null : a.allocationSource, window: a.deliveryWindow, status: a.status,
      badge: /Signed|Delivered/.test(a.status) ? 'badge-glow-green' : 'badge-glow-gold',
      receivedMT: a.receivedMt, remainingMT: Math.max(total - a.receivedMt, 0), deliveredPct: total ? round((a.receivedMt / total) * 100, 1) : 0,
      reconciliationStatus: a.reconciliationStatus, approvalStatus: a.approvalStatus, acknowledgedAt: stamp(a.acknowledgedAt),
      deadlineAt: stamp(a.deadlineAt), escalatedAt: stamp(a.escalatedAt), logisticsRef: a.logisticsRef,
      version: a.version, notes: hideSource ? null : a.notes
    };
  }

  amendmentToFrontend(m: QuotaAmendment) {
    return {
      id: m.id, allocationId: m.allocationId, type: m.amendmentType, before: m.beforeState, proposed: m.proposedState,
      justification: m.justification, evidence: m.evidence || [], impact: m.impact ?? null, status: m.status,
      targetVersion: m.targetVersion ?? null, rolledBackAt: stamp(m.rolledBackAt),
      requestedBy: m.requestedBy, decidedBy: m.decidedBy, decisionComments: m.decisionComments, createdAt: stamp(m.createdAt), decidedAt: stamp(m.decidedAt)
    };
  }

  private stateOf(a: QuotaAllocation) {
    return {
      npsbMT: a.npsbMt, ureaMT: a.ureaMt, otherMT: a.otherMt, deliveryWindow: a.deliveryWindow, recipientName: a.recipientName,
      allocationSource: a.allocationSource, version: a.version
    };
  }

  private async scopeRefs(rows: QuotaAllocation[], manager?: EntityManager): Promise<Map<string, UnitRef>> {
    const regionIds = [...new Set(rows.map(a => a.regionId))];
    const all = regionIds.length ? await (manager ? manager.getRepository(QuotaAllocation) : this.allocations).find({ where: { regionId: In(regionIds) } }) : [];
    const byId = new Map([...all, ...rows].map(a => [a.id, a]));
    const unitPaths = new Map((await this.adminUnits.byIds([...new Set(all.map(a => a.unitId).filter((u): u is string => !!u))], manager)).map(u => [u.id, u.path]));
    const paths = new Map<string, string | null>();
    const pathOf = (a: QuotaAllocation, depth = 0): string | null => {
      if (!paths.has(a.id)) {
        const parent = a.parentId ? byId.get(a.parentId) : undefined;
        const up = parent && depth < LEVEL_ORDER.length ? pathOf(parent, depth + 1) : null;
        const own = a.unitId ? unitPaths.get(a.unitId) : undefined;
        paths.set(a.id, own ?? (up && a.unitId ? `${up}.${ltreeLabel(a.unitId)}` : up));
      }
      return paths.get(a.id)!;
    };
    return new Map(rows.map(a => [a.id, { regionId: a.regionId, path: pathOf(a) }]));
  }

  private async visibleOnly(user: AuthUser, rows: QuotaAllocation[]): Promise<QuotaAllocation[]> {
    if (isNational(user)) return rows;
    const refs = await this.scopeRefs(rows);
    return rows.filter(a => unitVisible(user, refs.get(a.id)!));
  }

  private async assertAllocationScope(user: AuthUser, a: QuotaAllocation, act: boolean, manager?: EntityManager) {
    if (isNational(user)) return;
    const ref = (await this.scopeRefs([a], manager)).get(a.id)!;
    if (act) assertInScope(user, ref, 'quota allocation');
    else assertUnitVisible(user, ref, 'quota allocation');
  }


  async getAllocation(id: string, manager?: EntityManager): Promise<QuotaAllocation> {
    const a = await (manager ? manager.getRepository(QuotaAllocation) : this.allocations).findOneBy({ id });
    if (!a) throw Errors.notFound('Quota allocation');
    return a;
  }

  childLevel(level: string): string {
    const i = LEVEL_ORDER.indexOf(level);
    if (i < 0 || i === LEVEL_ORDER.length - 1) throw Errors.badRequest(`${level} allocations cannot be sub-allocated (Primary Cooperatives are final recipients)`);
    return LEVEL_ORDER[i + 1];
  }

  private async childTotals(parentId: string, excludeId: string | null = null, manager?: EntityManager) {
    const qb = (manager ? manager.getRepository(QuotaAllocation) : this.allocations).createQueryBuilder('a')
      .select('COALESCE(SUM(a.npsbMt),0)', 'npsb').addSelect('COALESCE(SUM(a.ureaMt),0)', 'urea').addSelect('COALESCE(SUM(a.otherMt),0)', 'other')
      .where('a.parentId = :pid', { pid: parentId });
    if (excludeId) qb.andWhere('a.id != :ex', { ex: excludeId });
    const r = await qb.getRawOne();
    return { npsb: Number(r?.npsb) || 0, urea: Number(r?.urea) || 0, other: Number(r?.other) || 0 };
  }

  /** MT each of these allocations has already passed down to the level below. */
  private async subAllocated(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const r: Array<{ pid: string; mt: string }> = await this.allocations.createQueryBuilder('a')
      .select('a.parentId', 'pid').addSelect('COALESCE(SUM(a.npsbMt + a.ureaMt + a.otherMt), 0)', 'mt')
      .where('a.parentId IN (:...ids)', { ids }).groupBy('a.parentId').getRawMany();
    return new Map(r.map(x => [x.pid, Number(x.mt) || 0]));
  }

  /** Rows for the screen, each with how much of it has been cascaded down (null for PCs, the last level). */
  private async withCascade(rows: QuotaAllocation[], lang?: string, user?: AuthUser) {
    const sub = await this.subAllocated(rows.filter(a => a.level !== 'PC').map(a => a.id));
    return rows.map(a => ({ ...this.allocationToFrontend(a, lang, user), subAllocatedMT: a.level === 'PC' ? null : round(sub.get(a.id) ?? 0, 3) }));
  }

  /** A unit gets one allocation per parent line: a second one must go through Amend instead. */
  private async assertUnitsFree(m: EntityManager, parentId: string, unitIds: Array<string | null | undefined>) {
    const ids = unitIds.filter((u): u is string => !!u);
    const twice = [...new Set(ids.filter((u, i) => ids.indexOf(u) !== i))];
    if (twice.length) throw Errors.unprocessable(`The same unit appears more than once: ${twice.join(', ')}`);
    if (!ids.length) return;
    const existing = await m.getRepository(QuotaAllocation).find({ where: { parentId, unitId: In(ids) } });
    if (existing.length) {
      throw Errors.conflict(`Already allocated under this line: ${existing.map(e => e.recipientName).join(', ')}. Use Amend to change an existing allocation.`);
    }
  }

  async remainingUnder(parent: QuotaAllocation, excludeId: string | null = null, manager?: EntityManager) {
    const k = await this.childTotals(parent.id, excludeId, manager);
    return { npsbMT: parent.npsbMt - k.npsb, ureaMT: parent.ureaMt - k.urea, otherMT: parent.otherMt - k.other };
  }

  private distributeExact(totalMt: number, shares: number[]): number[] {
    const target = Math.round(totalMt);
    if (!shares.length || target <= 0) return shares.map(() => 0);
    const exact = shares.map(s => target * s);
    const floored = exact.map(v => Math.floor(v));
    let remainder = target - floored.reduce((a, b) => a + b, 0);
    const order = exact
      .map((v, i) => ({ i, frac: v - floored[i] }))
      .sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < remainder; k++) {
      floored[order[k % order.length].i] += 1;
    }
    return floored;
  }

  async recommendChildren(parent: QuotaAllocation) {
    const level = this.childLevel(parent.level);
    const rule = '70% historical demand, 30% equal share';
    const childTypesByLevel: Record<string, string[]> = {
      ZONE: ['ZONE', 'SPECIAL_WOREDA', 'CITY_ADMIN'],
      WOREDA: ['WOREDA', 'SPECIAL_WOREDA', 'CITY_ADMIN'],
      KEBELE: ['KEBELE'],
      PC: ['PC', 'UNION']
    };
    const types = childTypesByLevel[level] ?? [level];
    const rows: Array<{ id: string; name: string; nameAm: string | null; type: string; hist: number }> = parent.unitId
      ? await this.ds.query(
          `SELECT au.id, au.name, au.name_am AS "nameAm", au.type,
                  COALESCE(
                    NULLIF((SELECT MAX(dt.quintals) / 10.0
                            FROM demand_totals dt
                            LEFT JOIN seasons s ON s.id = dt.season_id
                            WHERE dt.unit_id = au.id
                              AND dt.fertilizer_type = 'ALL'
                              AND (dt.season_id = $3 OR s.name = $3)), 0),
                    NULLIF((SELECT SUM(COALESCE(NULLIF(ds.total_approved_qtl, 0), ds.total_requested_qtl)) / 10.0
                            FROM demand_submissions ds
                            JOIN admin_units fau ON fau.id = ds.admin_unit_id
                            WHERE fau.path <@ au.path), 0),
                    (SELECT SUM(k.demand_mt)
                     FROM kebeles k
                     JOIN admin_units kau ON kau.id = k.id
                     WHERE kau.path <@ au.path),
                    0
                  ) AS hist
           FROM admin_units au
           WHERE au.parent_id = $1 AND au.type = ANY($2::text[])
           ORDER BY au.sort ASC, au.name ASC`,
          [parent.unitId, types, parent.season]
        )
      : [];

    const existingChildren = await this.allocations.find({
      where: { parentId: parent.id },
      select: ['unitId']
    });
    const allocatedIds = new Set(existingChildren.map(c => c.unitId).filter(Boolean));
    const unallocatedRows = rows.filter(u => !allocatedIds.has(u.id));
    if (rows.length > 0 && unallocatedRows.length === 0) {
      return { level, rule, allChildrenAllocated: true, recommendations: [] as any[] };
    }
    const targetRows = unallocatedRows;

    const units = targetRows.map(u => ({
      id: u.id,
      name: u.name,
      nameAm: u.nameAm,
      type: u.type,
      hist: Number(u.hist) || 0
    }));
    if (!units.length) return { level, rule, recommendations: [] as any[] };

    const remaining = await this.remainingUnder(parent);
    const targetNpsb = Math.max(0, remaining.npsbMT);
    const targetUrea = Math.max(0, remaining.ureaMT);
    const targetOther = Math.max(0, remaining.otherMT);

    const sumHist = units.reduce((s, u) => s + u.hist, 0);
    const shares = units.map(u =>
      sumHist > 0 ? 0.7 * (u.hist / sumHist) + 0.3 / units.length : 1 / units.length
    );
    const npsbSplit = this.distributeExact(targetNpsb, shares);
    const ureaSplit = this.distributeExact(targetUrea, shares);
    const otherSplit = this.distributeExact(targetOther, shares);

    return {
      level,
      rule,
      remainingNpsbMT: targetNpsb,
      remainingUreaMT: targetUrea,
      recommendations: units.map((u, idx) => ({
        unitId: u.id,
        name: u.name,
        nameAm: u.nameAm,
        unitType: u.type,
        historicalDemandMT: round(u.hist, 2),
        sharePercent: round(shares[idx] * 100, 2),
        npsbMT: npsbSplit[idx],
        ureaMT: ureaSplit[idx],
        otherMT: otherSplit[idx]
      }))
    };
  }

  private async canAuthorize(user: AuthUser, a: QuotaAllocation, manager?: EntityManager): Promise<boolean> {
    if (user.role === 'ADMIN') return true;
    const parentLevel = a.parentId ? (await this.getAllocation(a.parentId, manager)).level : 'MOA';
    const required = LEVEL_RANK[parentLevel];
    const have = LEVEL_RANK[user.role] ?? -1;
    return have >= required;
  }

  async list(user: AuthUser, f: AllocationFilter, lang?: string) {
    const where: any = {};
    if (f.level) where.level = String(f.level).toUpperCase();
    if (f.parentId) where.parentId = f.parentId;
    if (f.regionId) where.regionId = f.regionId;
    if (f.status) where.status = f.status;
    if (f.season) where.season = f.season;
    const rows = await this.allocations.find({ where, order: { sort: 'ASC', createdAt: 'ASC' } });
    return this.withCascade(await this.visibleOnly(user, rows), lang, user);
  }

  async downward(user: AuthUser, regionIdQ?: string, lang?: string, season?: string) {
    const regionId = regionIdQ || user.regionId || 'REG-OROMIA';
    const where: any = { regionId, level: Not('REGION') };
    if (season) where.season = season;
    const rows = await this.allocations.find({ where, order: { sort: 'ASC', createdAt: 'ASC' } });
    return this.withCascade(await this.visibleOnly(user, rows), lang, user);
  }

  async detail(user: AuthUser, id: string, lang?: string) {
    const a = await this.getAllocation(id);
    await this.assertAllocationScope(user, a, false);
    const children = await this.allocations.find({ where: { parentId: a.id }, order: { sort: 'ASC', createdAt: 'ASC' } });
    const amendments = await this.amendments.find({ where: { allocationId: a.id }, order: { createdAt: 'ASC' } });
    let unallocatedChildUnits: number | null = null;
    if (a.level !== 'PC') {
      const rec = await this.recommendChildren(a);
      unallocatedChildUnits = rec.allChildrenAllocated ? 0 : rec.recommendations.length;
    }
    return {
      ...this.allocationToFrontend(a, lang, user),
      remainingForSubAllocation: a.level === 'PC' ? null : await this.remainingUnder(a),
      unallocatedChildUnits,
      children: await this.withCascade(children, lang, user),
      amendments: amendments.map(m => this.amendmentToFrontend(m)),
      history: await this.audit.list({ target: a.id })
    };
  }

  async recommendation(user: AuthUser, id: string) {
    const a = await this.getAllocation(id);
    await this.assertAllocationScope(user, a, false);
    return this.recommendChildren(a);
  }

  async createChild(user: AuthUser, parentId: string, dto: CreateChildAllocationDto, ctx: RequestContext) {
    const parent = await this.getAllocation(parentId);
    await this.assertAllocationScope(user, parent, true);
    if (!['MOA', 'ADMIN'].includes(user.role) && OWNER_ROLE[parent.level] !== user.role) throw Errors.forbidden(`Only the ${parent.level} level can allocate below this line`);
    if (parent.approvalStatus !== 'APPROVED') throw Errors.conflict('Parent allocation must be approved before allocating downwards');
    const level = this.childLevel(parent.level);
    const otherMT = dto.otherMT ?? 0;
    const id = shortId(`QA-${level}`);
    await this.ds.transaction(async m => {
      await this.assertUnitsFree(m, parent.id, [dto.unitId]);
      const remaining = await this.remainingUnder(parent, null, m);
      if (dto.npsbMT > remaining.npsbMT + 0.001 || dto.ureaMT > remaining.ureaMT + 0.001 || otherMT > remaining.otherMT + 0.001) {
        throw Errors.unprocessable('Allocation exceeds the remaining quota under the parent line', [{ remaining }]);
      }
      const rec = level !== 'PC' ? (await this.recommendChildren(parent)).recommendations.find(r => r.unitId === dto.unitId) : null;
      if (rec && Math.abs(dto.npsbMT - rec.npsbMT) > rec.npsbMT * 0.1 && !dto.justification) {
        throw Errors.unprocessable('Allocation deviates >10% from the recommended allocation; justification is required', [{ recommended: rec }]);
      }
      const deadlineAt = new Date(Date.now() + (dto.deadlineDays ?? 5) * 86400000);
      await m.getRepository(QuotaAllocation).insert({
        id, level, parentId: parent.id, regionId: parent.regionId, unitId: dto.unitId, recipientName: dto.recipientName,
        recipientNameAm: dto.recipientNameAm || null, season: parent.season, npsbMt: dto.npsbMT, ureaMt: dto.ureaMT, otherMt: otherMT,
        allocationSource: dto.allocationSource || null, deliveryWindow: dto.deliveryWindow || null, status: 'Planned',
        notes: dto.notes || dto.justification || null, deadlineAt, createdBy: user.name, sort: 1000
      });
      await this.audit.record(user, 'QUOTA_ALLOCATED_DOWNWARD', id, { parentId: parent.id, level, npsbMT: dto.npsbMT, ureaMT: dto.ureaMT, justification: dto.justification }, ctx, m);
      await this.notifications.notify({
        role: level === 'PC' ? 'KEBELE' : level, unitId: dto.unitId, title: 'Quota allocated to you',
        message: `${dto.recipientName}: NPSB ${fmtMT(dto.npsbMT)}, Urea ${fmtMT(dto.ureaMT)}. Please review and approve.`, channels: ['IN_APP', 'SMS']
      }, m);
    });
    return this.allocationToFrontend(await this.getAllocation(id));
  }

  async createChildrenBulk(user: AuthUser, parentId: string, dto: BulkCreateChildAllocationsDto, ctx: RequestContext) {
    if (!dto.items?.length) throw Errors.badRequest('At least one child allocation item is required');
    const parent = await this.getAllocation(parentId);
    await this.assertAllocationScope(user, parent, true);
    if (!['MOA', 'ADMIN'].includes(user.role) && OWNER_ROLE[parent.level] !== user.role) {
      throw Errors.forbidden(`Only the ${parent.level} level can allocate below this line`);
    }
    if (parent.approvalStatus !== 'APPROVED') {
      throw Errors.conflict('Parent allocation must be approved before allocating downwards');
    }

    const level = this.childLevel(parent.level);
    const recommendations = level !== 'PC' ? (await this.recommendChildren(parent)).recommendations : [];
    const recByUnit = new Map(recommendations.map(r => [r.unitId, r]));

    const sumNpsb = dto.items.reduce((s, i) => s + Number(i.npsbMT || 0), 0);
    const sumUrea = dto.items.reduce((s, i) => s + Number(i.ureaMT || 0), 0);
    const sumOther = dto.items.reduce((s, i) => s + Number(i.otherMT || 0), 0);

    const createdIds: string[] = [];
    await this.ds.transaction(async m => {
      await this.assertUnitsFree(m, parent.id, dto.items.map(i => i.unitId));
      const remaining = await this.remainingUnder(parent, null, m);
      if (sumNpsb > remaining.npsbMT + 0.01 || sumUrea > remaining.ureaMT + 0.01 || sumOther > remaining.otherMT + 0.01) {
        throw Errors.unprocessable('Bulk allocation exceeds the remaining quota under the parent line', [{ remaining }]);
      }

      for (let idx = 0; idx < dto.items.length; idx++) {
        const item = dto.items[idx];
        const rec = recByUnit.get(item.unitId);
        if (rec && rec.npsbMT > 0 && Math.abs(item.npsbMT - rec.npsbMT) > rec.npsbMT * 0.1 && !item.justification) {
          throw Errors.unprocessable(`Allocation for ${item.recipientName} deviates >10% from recommendation; justification is required`, [{ recommended: rec }]);
        }
        const id = shortId(`QA-${level}`);
        const deadlineAt = new Date(Date.now() + (item.deadlineDays ?? 5) * 86400000);
        await m.getRepository(QuotaAllocation).insert({
          id, level, parentId: parent.id, regionId: parent.regionId, unitId: item.unitId, recipientName: item.recipientName,
          recipientNameAm: item.recipientNameAm || null, season: parent.season, npsbMt: item.npsbMT, ureaMt: item.ureaMT, otherMt: item.otherMT ?? 0,
          allocationSource: item.allocationSource || parent.allocationSource || null, deliveryWindow: item.deliveryWindow || parent.deliveryWindow || null,
          status: 'Planned', notes: item.notes || item.justification || null, deadlineAt, createdBy: user.name, sort: idx + 1
        });
        createdIds.push(id);
        await this.audit.record(user, 'QUOTA_ALLOCATED_DOWNWARD', id, { parentId: parent.id, level, npsbMT: item.npsbMT, ureaMT: item.ureaMT, bulk: true }, ctx, m);
        await this.notifications.notify({
          role: level === 'PC' ? 'KEBELE' : level, unitId: item.unitId, title: 'Quota allocated to you',
          message: `${item.recipientName}: NPSB ${fmtMT(item.npsbMT)}, Urea ${fmtMT(item.ureaMT)}. Please review and approve.`, channels: ['IN_APP', 'SMS']
        }, m);
      }
    });

    const created = await this.allocations.findBy({ id: In(createdIds) });
    return created.map(a => this.allocationToFrontend(a));
  }

  async approve(user: AuthUser, id: string, cred: { pin?: string; password?: string }, ctx: RequestContext) {
    const a = await this.getAllocation(id);
    await this.assertAllocationScope(user, a, true);
    if (a.approvalStatus === 'APPROVED') throw Errors.conflict('Allocation already approved');
    const allowed = ['MOA', 'ADMIN'].includes(user.role) || user.role === a.level || (a.level === 'PC' && user.role === 'KEBELE');
    if (!allowed) throw Errors.forbidden(`Only the ${a.level} level can approve this allocation`);
    const signature = await this.ds.transaction(async m => {
      const sig = await this.signatures.sign(user, cred, 'QUOTA_ALLOCATION', a.id, { npsb: a.npsbMt, urea: a.ureaMt, version: a.version }, m);
      await m.getRepository(QuotaAllocation).update({ id: a.id }, { approvalStatus: 'APPROVED', status: APPROVED_LABEL[a.level], signatureId: sig.id });
      await this.audit.record(user, 'QUOTA_ALLOCATION_APPROVED', a.id, { signatureId: sig.id }, ctx, m);
      return sig;
    });
    return { ...this.allocationToFrontend(await this.getAllocation(a.id)), signature };
  }

  async acknowledge(user: AuthUser, id: string, ctx: RequestContext) {
    const a = await this.getAllocation(id);
    await this.assertAllocationScope(user, a, true);
    await this.ds.transaction(async m => {
      await m.getRepository(QuotaAllocation).update({ id: a.id }, { acknowledgedAt: new Date(), acknowledgedBy: user.name });
      await this.audit.record(user, 'QUOTA_ALLOCATION_ACKNOWLEDGED', a.id, null, ctx, m);
    });
    return this.allocationToFrontend(await this.getAllocation(a.id));
  }

  async updateDelivery(user: AuthUser, id: string, dto: DeliveryUpdateDto, ctx: RequestContext) {
    const a = await this.getAllocation(id);
    await this.assertAllocationScope(user, a, true);
    const received = dto.receivedMT ?? a.receivedMt;
    const total = a.npsbMt + a.ureaMt + a.otherMt;
    const status = dto.status || (received >= total ? 'Delivered' : received > 0 ? 'Partially Delivered' : a.status);
    const recon = Math.abs(received - total) < 0.01 ? 'Reconciled' : received > 0 && status === 'Delivered' ? 'Discrepancy' : 'Pending';
    await this.ds.transaction(async m => {
      await m.getRepository(QuotaAllocation).update({ id: a.id }, { receivedMt: received, status, reconciliationStatus: recon });
      await this.audit.record(user, 'QUOTA_DELIVERY_STATUS_UPDATED', a.id, { old: { receivedMT: a.receivedMt, status: a.status }, new: { receivedMT: received, status } }, ctx, m);
      if (recon === 'Discrepancy') {
        await this.alerts.raise({
          severity: 'MEDIUM_YELLOW', title: `Delivery discrepancy: ${a.recipientName}`, category: 'Logistics & Warehousing',
          trigger: `Delivered ${received} MT vs planned ${total} MT`, affectedArea: a.recipientName, sourceType: 'QUOTA_ALLOCATION', sourceId: a.id,
          unitId: a.unitId && (await this.adminUnits.findById(a.unitId, m)) ? a.unitId : a.regionId,
          dedupeKey: `DISCREPANCY-${a.id}-${received}`
        }, m);
      }
    });
    return this.allocationToFrontend(await this.getAllocation(a.id));
  }

  async myAllocation(user: AuthUser, lang?: string, season?: string) {
    const ownUnit = (user as any).adminUnitId as string | undefined;
    let units: string[] = [];
    if (user.role === 'UNION' && ownUnit) {
      const linked = (await this.ds.query(
        `SELECT id FROM admin_units WHERE type = 'PC' AND union_id = $1 AND active = true ORDER BY sort, name`,
        [ownUnit]
      )) as Array<{ id: string }>;
      units = linked.map(r => r.id);
      if (!units.length) return [];
    } else {
      units = user.role === 'PC' && ownUnit
        ? [ownUnit]
        : [ownUnit, user.kebeleId, user.woredaId, user.zoneId, user.regionId].filter(Boolean) as string[];
    }
    if (!units.length) throw Errors.badRequest('Your account is not attached to an administrative unit');
    const where: any = { unitId: In(units) };
    if (user.role === 'PC' || user.role === 'UNION') where.level = 'PC';
    if (season) where.season = season;
    const rows = await this.allocations.find({ where, order: { sort: 'ASC', createdAt: 'ASC' } });
    return rows.map(a => {
      const { source: _s, notes: _n, ...rest } = this.allocationToFrontend(a, lang, user);
      return {
        ...rest,
        readOnly: true,
        contactInfo: 'Woreda Agriculture Office / EFMIS Helpline (*804#)'
      };
    });
  }

  async unionStoreStock(user: AuthUser) {
    const ownUnit = (user as any).adminUnitId as string | undefined;
    if (!ownUnit) return null;
    const rows = (await this.ds.query(
      `SELECT w.id, w.code, w.name, COALESCE(w.capacity_mt, 0)::float8 AS capacity_mt,
              p.sku, p.name AS product_name,
              COALESCE(ib.on_hand_quantity, 0)::float8 AS on_hand_mt,
              COALESCE(ib.reserved_quantity, 0)::float8 AS reserved_mt
       FROM warehouses w
       LEFT JOIN inventory_balances ib ON ib.warehouse_id = w.id
       LEFT JOIN products p ON p.id = ib.product_id
       WHERE w.admin_unit_id = $1 AND w.kind = 'UNION_STORE'
       ORDER BY w.sort ASC, p.sku ASC`,
      [ownUnit]
    )) as Array<{
      id: string;
      code: string;
      name: string;
      capacity_mt: number;
      sku: string | null;
      product_name: string | null;
      on_hand_mt: number;
      reserved_mt: number;
    }>;
    if (!rows.length) return null;
    const first = rows[0];
    const byProduct = rows
      .filter(r => r.sku)
      .map(r => ({
        sku: r.sku as string,
        name: r.product_name ?? (r.sku as string),
        onHandMt: Number(r.on_hand_mt) || 0,
        reservedMt: Number(r.reserved_mt) || 0,
        availableMt: Math.max(0, (Number(r.on_hand_mt) || 0) - (Number(r.reserved_mt) || 0))
      }));
    const onHandMt = byProduct.reduce((s, p) => s + p.onHandMt, 0);
    const reservedMt = byProduct.reduce((s, p) => s + p.reservedMt, 0);
    return {
      warehouseId: first.id,
      warehouseCode: first.code,
      warehouseName: first.name,
      capacityMt: Number(first.capacity_mt) || 0,
      onHandMt,
      reservedMt,
      availableMt: Math.max(0, onHandMt - reservedMt),
      byProduct
    };
  }

  async listAmendments(user: AuthUser, status?: string) {
    const rows = await this.amendments.find({ where: status ? { status } : {}, order: { createdAt: 'DESC' } });
    const lines = await this.visibleOnly(user, rows.length ? await this.allocations.findBy({ id: In([...new Set(rows.map(m => m.allocationId))]) }) : []);
    const visible = new Set(lines.map(a => a.id));
    return rows.filter(m => visible.has(m.allocationId)).map(m => this.amendmentToFrontend(m));
  }

  private async computeAmendmentImpact(a: QuotaAllocation, dto: CreateAmendmentDto) {
    const before = this.stateOf(a);
    const changes = Object.fromEntries(Object.entries(dto.proposed || {}).filter(([, v]) => v !== undefined));
    const proposed = { ...before, ...changes };
    const parent = a.parentId ? await this.getAllocation(a.parentId) : null;
    const beforeTotal = before.npsbMT + before.ureaMT + before.otherMT;
    const proposedTotal = proposed.npsbMT + proposed.ureaMT + proposed.otherMT;
    const deltaTotal = proposedTotal - beforeTotal;
    const changePct = round((deltaTotal / Math.max(beforeTotal, 1)) * 100, 2);
    let parentRemainingAfter: { npsbMT: number; ureaMT: number } | null = null;
    if (parent) {
      const r = await this.remainingUnder(parent, a.id);
      parentRemainingAfter = { npsbMT: r.npsbMT - proposed.npsbMT, ureaMT: r.ureaMT - proposed.ureaMT };
    }
    const children = await this.allocations.find({ where: { parentId: a.id }, order: { sort: 'ASC', createdAt: 'ASC' } });
    const kids = await this.childTotals(a.id);
    const belowChildAllocated = proposed.npsbMT < kids.npsb - 0.001 || proposed.ureaMT < kids.urea - 0.001;
    const belowReceivedMT = proposedTotal < (a.receivedMt || 0) - 0.001;
    const exceedsParent = Boolean(parentRemainingAfter && (parentRemainingAfter.npsbMT < -0.001 || parentRemainingAfter.ureaMT < -0.001));
    const alternatives: string[] = [];
    if (belowChildAllocated) alternatives.push('Reduce sub-allocations first, or amend the child lines proportionally');
    if (belowReceivedMT) alternatives.push(`Already received ${a.receivedMt} MT; use QUALITY_CORRECTION or ADMINISTRATIVE_CORRECTION if adjusting delivered stock`);

    const impact: any = {
      deltaMT: deltaTotal,
      changePct,
      significant: Math.abs(changePct) >= RULES.amendmentEscalationPct,
      exceedsParent,
      belowChildAllocated,
      belowReceivedMT,
      parentRemainingAfter,
      childrenAffected: children.map(c => c.recipientName),
      deliveryAffected: ['In Transit', 'Delivered', 'Partially Delivered'].includes(a.status),
      childAllocatedTotals: { npsb: kids.npsb, urea: kids.urea },
      ...(alternatives.length ? { alternatives } : {})
    };

    return { before, proposed, parent, children, deltaTotal, changePct, impact };
  }

  async previewAmendment(user: AuthUser, allocationId: string, dto: CreateAmendmentDto) {
    const a = await this.getAllocation(allocationId);
    await this.assertAllocationScope(user, a, false);
    const { before, proposed, impact } = await this.computeAmendmentImpact(a, dto);
    return { allocationId: a.id, currentVersion: a.version, before, proposed, impact };
  }

  async getAllocationVersions(user: AuthUser, allocationId: string) {
    const a = await this.getAllocation(allocationId);
    await this.assertAllocationScope(user, a, false);
    const approved = await this.amendments.find({
      where: { allocationId: a.id, status: 'APPROVED' },
      order: { decidedAt: 'ASC', createdAt: 'ASC' }
    });
    const versions: any[] = [];
    if (approved.length === 0) {
      versions.push({
        version: a.version,
        state: this.stateOf(a),
        amendmentId: null,
        amendmentType: 'INITIAL',
        justification: 'Initial allocation',
        decidedBy: a.createdBy,
        decidedAt: stamp(a.createdAt),
        isCurrent: true
      });
      return versions;
    }
    versions.push({
      version: approved[0].beforeState?.version ?? 1,
      state: approved[0].beforeState,
      amendmentId: null,
      amendmentType: 'INITIAL',
      justification: 'Initial allocation',
      decidedBy: a.createdBy,
      decidedAt: stamp(a.createdAt),
      isCurrent: false
    });
    for (let i = 0; i < approved.length; i++) {
      const m = approved[i];
      const ver = m.targetVersion ?? (m.beforeState?.version ? m.beforeState.version + 1 : i + 2);
      versions.push({
        version: ver,
        state: { ...m.proposedState, version: ver },
        amendmentId: m.id,
        amendmentType: m.amendmentType,
        justification: m.justification,
        decidedBy: m.decidedBy,
        decidedAt: stamp(m.decidedAt),
        isCurrent: i === approved.length - 1
      });
    }
    return versions;
  }

  async createAmendment(user: AuthUser, allocationId: string, dto: CreateAmendmentDto, ctx: RequestContext) {
    const a = await this.getAllocation(allocationId);
    await this.assertAllocationScope(user, a, true);
    const { before, proposed, parent, changePct, impact } = await this.computeAmendmentImpact(a, dto);
    if (impact.exceedsParent) {
      throw Errors.unprocessable('Amended quantity exceeds what is available under the parent allocation', [impact]);
    }
    if (impact.belowChildAllocated) {
      throw Errors.unprocessable('Amended quantity is below what is already allocated to child units. Reduce or amend the child lines first', [impact]);
    }
    if (impact.belowChildAllocated) {
      throw Errors.unprocessable('Amended quantity is below what is already allocated to child units. Reduce or amend the child lines first', [impact]);
    }
    if (impact.belowReceivedMT && !['QUALITY_CORRECTION', 'ADMINISTRATIVE_CORRECTION'].includes(dto.type)) {
      throw Errors.unprocessable(`Amended total cannot be less than already received ${a.receivedMt} MT`, [impact]);
    }
    const id = shortId('AMD');
    const evidence = (dto.evidence || []).map(e => ({ name: e.name, ...(e.url ? { url: e.url } : {}) }));
    await this.ds.transaction(async m => {
      await m.getRepository(QuotaAmendment).insert({
        id, allocationId: a.id, amendmentType: dto.type, beforeState: before as any, proposedState: proposed as any, justification: dto.justification,
        evidence: evidence as any, impact, requestedBy: user.name
      });
      await this.audit.record(user, 'QUOTA_AMENDMENT_REQUESTED', a.id, { amendmentId: id, type: dto.type, old: before, new: proposed, reason: dto.justification }, ctx, m);
      const approverRole = parent ? parent.level : 'MOA';
      await this.notifications.notify({
        role: approverRole, title: impact.significant ? 'URGENT: significant quota amendment' : 'Quota amendment awaiting approval',
        message: `${a.recipientName}: ${dto.type} (${changePct}%)`, channels: impact.significant ? ['IN_APP', 'EMAIL', 'SMS'] : ['IN_APP']
      }, m);
    });
    return this.amendmentToFrontend((await this.amendments.findOneBy({ id }))!);
  }

  async decideAmendment(user: AuthUser, id: string, dto: AmendmentDecisionDto, ctx: RequestContext) {
    const m0 = await this.amendments.findOneBy({ id });
    if (!m0) throw Errors.notFound('Amendment');
    if (m0.status !== 'PENDING_APPROVAL') throw Errors.conflict(`Amendment is ${m0.status}`);
    const a = await this.getAllocation(m0.allocationId);
    await this.assertAllocationScope(user, a, true);
    if (!(await this.canAuthorize(user, a))) throw Errors.forbidden('Amendments require approval from the original authorising level (or higher)');
    if (!dto.approve && !dto.comments) throw Errors.badRequest('Comments are required when rejecting an amendment');
    await this.ds.transaction(async m => {
      if (dto.approve) {
        // Re-check against the live hierarchy: other amendments may have been approved since this one was requested.
        const p = m0.proposedState || {};
        const cur0 = await this.getAllocation(a.id, m);
        if (cur0.parentId) {
          const parent = await this.getAllocation(cur0.parentId, m);
          const r = await this.remainingUnder(parent, cur0.id, m);
          if (r.npsbMT - (p.npsbMT ?? 0) < -0.001 || r.ureaMT - (p.ureaMT ?? 0) < -0.001) {
            throw Errors.unprocessable('Cannot approve: the parent allocation no longer has enough quota left for this amendment', [{ remaining: r }]);
          }
        }
        const kids = await this.childTotals(cur0.id, null, m);
        if ((p.npsbMT ?? 0) < kids.npsb - 0.001 || (p.ureaMT ?? 0) < kids.urea - 0.001) {
          throw Errors.unprocessable('Cannot approve: the amended quantity is below what is already allocated to child units', [{ childAllocated: kids }]);
        }
      }
      const signature = await this.signatures.sign(user, dto, 'QUOTA_AMENDMENT', m0.id, { approve: dto.approve, proposed: m0.proposedState }, m);
      const cur = await this.getAllocation(a.id, m);
      const nextVersion = dto.approve ? cur.version + 1 : null;
      await m.getRepository(QuotaAmendment).update({ id: m0.id }, {
        status: dto.approve ? 'APPROVED' : 'REJECTED', decidedBy: user.name, decisionComments: dto.comments || null,
        signatureId: signature.id, targetVersion: nextVersion, decidedAt: new Date()
      });
      if (dto.approve) {
        const p = m0.proposedState || {};
        await m.getRepository(QuotaAllocation).update({ id: a.id }, {
          npsbMt: p.npsbMT, ureaMt: p.ureaMT, otherMt: p.otherMT, deliveryWindow: p.deliveryWindow ?? null, recipientName: p.recipientName,
          allocationSource: p.allocationSource ?? null, version: nextVersion!
        });
        const childLines = await m.getRepository(QuotaAllocation).findBy({ parentId: a.id });
        for (const child of childLines) {
          await this.notifications.notify({
            role: child.level === 'PC' ? 'KEBELE' : child.level, unitId: child.unitId ?? undefined,
            title: `Parent quota amended (${a.recipientName})`,
            message: `${m0.amendmentType}: ${m0.justification}`, channels: ['IN_APP']
          }, m);
        }
      }
      await this.audit.record(user, dto.approve ? 'QUOTA_AMENDMENT_APPROVED' : 'QUOTA_AMENDMENT_REJECTED', a.id, { amendmentId: m0.id, comments: dto.comments, signatureId: signature.id, targetVersion: nextVersion }, ctx, m);
      await this.notifications.notify({
        role: a.level === 'PC' ? 'KEBELE' : a.level, unitId: a.unitId, title: `Quota amendment ${dto.approve ? 'approved' : 'rejected'}`,
        message: `${a.recipientName}: ${m0.amendmentType}. ${m0.justification}`, channels: ['IN_APP', 'SMS']
      }, m);
    });
    return this.amendmentToFrontend((await this.amendments.findOneBy({ id: m0.id }))!);
  }

  /** Scoped credit-arrears drill-down: National -> Region -> Zone -> Woreda -> Kebele -> Farmer. */
  async arrearsDrilldown(user: AuthUser, unitId?: string) {
    const national = isNational(user);
    const userScopeId =
      user.adminUnitId ||
      user.kebeleId ||
      user.woredaId ||
      user.zoneId ||
      user.regionId ||
      null;
    const targetUnitId = unitId || (national ? null : userScopeId);

    if (!targetUnitId) {
      const rows: Array<{
        id: string;
        name: string;
        code: string;
        regionArrearsEtb: number;
        farmerArrearsEtb: number;
        farmersWithArrears: string;
        totalFarmers: string;
      }> = await this.ds.query(`
        SELECT
          r.id,
          r.name,
          r.code,
          COALESCE(r.credit_arrears_etb, 0) AS "regionArrearsEtb",
          COALESCE(SUM(f.credit_arrears_etb), 0) AS "farmerArrearsEtb",
          COUNT(f.id) FILTER (WHERE COALESCE(f.credit_arrears_etb, 0) > 0) AS "farmersWithArrears",
          COUNT(f.id) AS "totalFarmers"
        FROM regions r
        LEFT JOIN farmers f ON f.region_id = r.id AND f.deleted = false
        GROUP BY r.id, r.name, r.code, r.credit_arrears_etb, r.sort
        ORDER BY COALESCE(r.credit_arrears_etb, 0) DESC, r.sort ASC
      `);
      return {
        level: 'NATIONAL' as const,
        currentUnit: null,
        breadcrumb: [{ id: null as string | null, name: 'All Regions', type: 'NATIONAL' }],
        units: rows.map((r) => ({
          id: r.id,
          name: r.name,
          code: r.code,
          type: 'REGION',
          regionArrearsETB: round(Number(r.regionArrearsEtb) || 0, 2),
          farmerArrearsETB: round(Number(r.farmerArrearsEtb) || 0, 2),
          farmersWithArrears: Number(r.farmersWithArrears) || 0,
          totalFarmers: Number(r.totalFarmers) || 0
        })),
        farmers: []
      };
    }

    const [unit] = (await this.ds.query(
      `SELECT id, name, type, parent_id AS "parentId", path::text AS path FROM admin_units WHERE id = $1`,
      [targetUnitId]
    )) as Array<{ id: string; name: string; type: string; parentId: string | null; path: string }>;
    if (!unit) throw Errors.notFound('Admin unit');

    if (!national) {
      if (!userScopeId) throw Errors.forbidden('No administrative unit assigned to your account');
      const allowed = await this.ds.query(
        `SELECT 1 FROM admin_units u, admin_units s WHERE u.id = $1 AND s.id = $2 AND u.path <@ s.path`,
        [targetUnitId, userScopeId]
      );
      if (allowed.length === 0) {
        throw Errors.forbidden('You can only inspect credit arrears within your own administrative scope');
      }
    }

    const ancestors = (await this.ds.query(
      `SELECT id, name, type FROM admin_units WHERE path @> $1::ltree AND type <> 'COUNTRY' ORDER BY nlevel(path) ASC`,
      [unit.path]
    )) as Array<{ id: string; name: string; type: string }>;

    const breadcrumb: Array<{ id: string | null; name: string; type: string }> = [
      ...(national ? [{ id: null, name: 'All Regions', type: 'NATIONAL' }] : []),
      ...ancestors
    ];

    if (unit.type === 'KEBELE') {
      const farmers = (await this.ds.query(
        `SELECT
          id,
          name,
          fayda_id AS "faydaId",
          phone,
          COALESCE(credit_arrears_etb, 0) AS "creditArrearsETB",
          credit_score AS "creditScore",
          telebirr_phone AS "telebirrPhone"
        FROM farmers
        WHERE kebele_id = $1 AND deleted = false
        ORDER BY COALESCE(credit_arrears_etb, 0) DESC, name ASC
        LIMIT 200`,
        [unit.id]
      )) as Array<{
        id: string;
        name: string;
        faydaId: string | null;
        phone: string | null;
        creditArrearsETB: number;
        creditScore: number | null;
        telebirrPhone: string | null;
      }>;
      return {
        level: 'KEBELE' as const,
        currentUnit: { id: unit.id, name: unit.name, type: unit.type },
        breadcrumb,
        units: [],
        farmers: farmers.map((f) => ({
          ...f,
          creditArrearsETB: round(Number(f.creditArrearsETB) || 0, 2)
        }))
      };
    }

    const farmerColMap: Record<string, string> = {
      REGION: 'zone_id',
      ZONE: 'woreda_id',
      WOREDA: 'kebele_id'
    };
    const farmerCol = farmerColMap[unit.type] ?? 'kebele_id';
    const childRows = (await this.ds.query(
      `SELECT
        u.id,
        u.name,
        u.type,
        COALESCE(SUM(f.credit_arrears_etb), 0) AS "farmerArrearsEtb",
        COUNT(f.id) FILTER (WHERE COALESCE(f.credit_arrears_etb, 0) > 0) AS "farmersWithArrears",
        COUNT(f.id) AS "totalFarmers"
      FROM admin_units u
      LEFT JOIN farmers f ON f.${farmerCol} = u.id AND f.deleted = false
      WHERE u.parent_id = $1 AND u.active = true
      GROUP BY u.id, u.name, u.type
      ORDER BY COALESCE(SUM(f.credit_arrears_etb), 0) DESC, u.name ASC`,
      [unit.id]
    )) as Array<{
      id: string;
      name: string;
      type: string;
      farmerArrearsEtb: number;
      farmersWithArrears: string;
      totalFarmers: string;
    }>;

    return {
      level: unit.type,
      currentUnit: { id: unit.id, name: unit.name, type: unit.type },
      breadcrumb,
      units: childRows.map((u) => ({
        id: u.id,
        name: u.name,
        code: null,
        type: u.type,
        regionArrearsETB: null as number | null,
        farmerArrearsETB: round(Number(u.farmerArrearsEtb) || 0, 2),
        farmersWithArrears: Number(u.farmersWithArrears) || 0,
        totalFarmers: Number(u.totalFarmers) || 0
      })),
      farmers: []
    };
  }
}
