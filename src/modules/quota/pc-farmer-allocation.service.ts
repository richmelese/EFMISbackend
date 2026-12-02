import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Errors } from '../../common/utils/errors';
import { AuthUser } from '../../common/types/auth-user';
import { FarmerAllocation, QuotaAllocation } from './entities/quota.entities';

type Kind = 'npsb' | 'urea' | 'other';
type Amounts = Record<Kind, number>;
const KINDS: Kind[] = ['npsb', 'urea', 'other'];
const MT_TO_QTL = 10;
const cents = (n: number) => Math.round(n * 100);
/** Supply is rounded down, so farmers never get a fraction more than the cooperative has */
const supplyCents = (n: number) => Math.floor(n * 100 + 1e-6);
const zero = (): Amounts => ({ npsb: 0, urea: 0, other: 0 });
const kindOf = (fertilizerType: string): Kind => (/^NPS_?B?$/i.test(fertilizerType) ? 'npsb' : /^UREA$/i.test(fertilizerType) ? 'urea' : 'other');

export interface FarmerAllocationInput {
  farmerId: string;
  npsbQtl: number;
  ureaQtl: number;
  otherQtl?: number;
  reason?: string;
}

/**
 * Splits a PC's quota among its member farmers, in proportion to the demand the kebele approved.
 * Less quota than demand: everyone gets the same percentage. More quota than demand: nobody gets more than approved,
 * and the rest stays at the PC as carry-over.
 */
@Injectable()
export class PcFarmerAllocationService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(QuotaAllocation) private readonly allocations: Repository<QuotaAllocation>,
    @InjectRepository(FarmerAllocation) private readonly farmerAllocations: Repository<FarmerAllocation>
  ) {}

  /** Largest-remainder split of `total` (in cents) by weight, so the parts always add up exactly. */
  private distribute(totalCents: number, weights: number[]): number[] {
    const sum = weights.reduce((s, w) => s + w, 0);
    if (totalCents <= 0 || sum <= 0) return weights.map(() => 0);
    const exact = weights.map((w) => (totalCents * w) / sum);
    const parts = exact.map(Math.floor);
    let left = totalCents - parts.reduce((s, p) => s + p, 0);
    const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r);
    for (let k = 0; left > 0; k++, left--) parts[order[k % order.length].i] += 1;
    return parts;
  }

  private async pcAllocation(user: AuthUser, id: string): Promise<QuotaAllocation> {
    const a = await this.allocations.findOneBy({ id });
    if (!a || a.level !== 'PC') throw Errors.notFound('Primary cooperative allocation');
    if (user.role === 'PC' && a.unitId !== user.adminUnitId) throw Errors.forbidden('This allocation belongs to another cooperative');
    return a;
  }

  private supply(a: QuotaAllocation): Amounts {
    return { npsb: a.npsbMt * MT_TO_QTL, urea: a.ureaMt * MT_TO_QTL, other: a.otherMt * MT_TO_QTL };
  }

  private async members(a: QuotaAllocation) {
    const farmers = (await this.ds.query(`SELECT id, name, phone FROM farmers WHERE pc_id = $1 ORDER BY name`, [a.unitId])) as Array<{ id: string; name: string; phone: string | null }>;
    const approved = new Map<string, Amounts>();
    if (farmers.length) {
      const rows = (await this.ds.query(
        `SELECT ds.farmer_id, dl.fertilizer_type, SUM(COALESCE(dl.approved_qtl, 0))::float AS qtl
           FROM demand_submissions ds
           JOIN demand_lines dl ON dl.submission_id = ds.id
           LEFT JOIN seasons s ON s.id = ds.season_id
          WHERE ds.farmer_id = ANY($1) AND (ds.season_id = $2 OR s.name = $2)
          GROUP BY ds.farmer_id, dl.fertilizer_type`,
        [farmers.map((f) => f.id), a.season]
      )) as Array<{ farmer_id: string; fertilizer_type: string; qtl: number }>;
      for (const r of rows) {
        const cur = approved.get(r.farmer_id) ?? zero();
        cur[kindOf(r.fertilizer_type)] += Number(r.qtl) || 0;
        approved.set(r.farmer_id, cur);
      }
    }
    return farmers.map((f) => ({ ...f, approved: approved.get(f.id) ?? zero() }));
  }

  /** What the system would give each farmer. */
  private propose(members: Array<{ approved: Amounts }>, supply: Amounts): { shares: Amounts[]; carryOver: Amounts } {
    const shares = members.map(zero);
    const carryOver = zero();
    for (const k of KINDS) {
      const demand = members.reduce((s, m) => s + m.approved[k], 0);
      const available = supplyCents(supply[k]);
      const give = Math.min(available, cents(demand));
      const parts = this.distribute(give, members.map((m) => m.approved[k]));
      parts.forEach((p, i) => (shares[i][k] = p / 100));
      carryOver[k] = (available - give) / 100;
    }
    return { shares, carryOver };
  }

  async proposal(user: AuthUser, allocationId: string) {
    const a = await this.pcAllocation(user, allocationId);
    const members = await this.members(a);
    const supply = this.supply(a);
    const { shares, carryOver } = this.propose(members, supply);
    const saved = new Map((await this.farmerAllocations.findBy({ allocationId })).map((r) => [r.farmerId, r]));
    const done = !!a.farmersAllocatedAt;

    return {
      allocation: {
        id: a.id,
        name: a.recipientName,
        season: a.season,
        status: a.status,
        approvalStatus: a.approvalStatus,
        supplyQtl: supply,
        farmersAllocatedAt: a.farmersAllocatedAt,
        carryOverMt: { npsb: a.carryOverNpsbMt, urea: a.carryOverUreaMt, other: a.carryOverOtherMt }
      },
      farmerCount: members.length,
      rows: members.map((m, i) => {
        const s = saved.get(m.id);
        return {
          farmerId: m.id,
          name: m.name,
          phone: m.phone,
          approved: m.approved,
          proposed: shares[i],
          current: s ? { npsb: s.npsbQtl, urea: s.ureaQtl, other: s.otherQtl } : null,
          adjusted: s?.adjusted ?? false,
          reason: s?.reason ?? null
        };
      }),
      totals: {
        approved: Object.fromEntries(KINDS.map((k) => [k, members.reduce((s, m) => s + m.approved[k], 0)])),
        proposedCarryOverQtl: carryOver,
        saved: done
      }
    };
  }

  async save(user: AuthUser, allocationId: string, items: FarmerAllocationInput[]) {
    const a = await this.pcAllocation(user, allocationId);
    if (a.approvalStatus !== 'APPROVED') throw Errors.unprocessable('The kebele has not signed this allocation yet');
    const members = await this.members(a);
    const byId = new Map(members.map((m, i) => [m.id, { m, i }]));
    const supply = this.supply(a);
    const { shares } = this.propose(members, supply);
    const sent = new Map(items.map((it) => [it.farmerId, it]));
    const unknown = items.find((it) => !byId.has(it.farmerId));
    if (unknown) throw Errors.unprocessable(`Farmer ${unknown.farmerId} is not a member of this cooperative`);

    const totals = zero();
    const errors: Array<{ field: string; message: string }> = [];
    const rows = members.map((m, i) => {
      const it = sent.get(m.id);
      const give: Amounts = it ? { npsb: Number(it.npsbQtl) || 0, urea: Number(it.ureaQtl) || 0, other: Number(it.otherQtl) || 0 } : shares[i];
      const adjusted = KINDS.some((k) => cents(give[k]) !== cents(shares[i][k]));
      const reason = it?.reason?.trim() || null;
      if (KINDS.some((k) => give[k] < 0)) errors.push({ field: m.id, message: `${m.name}: amounts cannot be negative` });
      if (adjusted && !reason) errors.push({ field: m.id, message: `${m.name}: a reason is required when you change the proposed amount` });
      KINDS.forEach((k) => (totals[k] += give[k]));
      return { m, give, adjusted, reason };
    });
    for (const k of KINDS) {
      if (cents(totals[k]) > supplyCents(supply[k])) {
        errors.push({ field: k, message: `${k.toUpperCase()}: ${totals[k].toFixed(2)} Qtl is more than the cooperative's ${supply[k].toFixed(2)} Qtl` });
      }
    }
    if (errors.length) throw Errors.unprocessable('Farmer allocation validation failed', errors);

    const carry = Object.fromEntries(KINDS.map((k) => [k, Math.max(0, supplyCents(supply[k]) - cents(totals[k])) / 100 / MT_TO_QTL])) as Amounts;
    await this.ds.transaction(async (m) => {
      await m.getRepository(FarmerAllocation).delete({ allocationId });
      if (rows.length) {
        await m.getRepository(FarmerAllocation).insert(
          rows.map((r) => ({
            id: `${allocationId}:${r.m.id}`.slice(0, 80),
            allocationId,
            farmerId: r.m.id,
            season: a.season,
            approvedNpsbQtl: r.m.approved.npsb,
            approvedUreaQtl: r.m.approved.urea,
            approvedOtherQtl: r.m.approved.other,
            npsbQtl: r.give.npsb,
            ureaQtl: r.give.urea,
            otherQtl: r.give.other,
            adjusted: r.adjusted,
            reason: r.reason,
            createdBy: user.name ?? user.id
          }))
        );
      }
      await m.getRepository(QuotaAllocation).update(
        { id: allocationId },
        { carryOverNpsbMt: carry.npsb, carryOverUreaMt: carry.urea, carryOverOtherMt: carry.other, farmersAllocatedAt: new Date(), farmersAllocatedBy: user.name ?? user.id }
      );
    });
    return this.proposal(user, allocationId);
  }

  /** The PC warehouse: what each PC received, gave to farmers and still holds as carry-over. */
  async warehouse(user: AuthUser) {
    let where = `a.level = 'PC'`;
    const params: unknown[] = [];
    if (user.role === 'PC') {
      params.push(user.adminUnitId);
      where += ` AND a.unit_id = $1`;
    } else if (user.adminUnitId && !['MOA', 'ADMIN'].includes(user.role) && user.role !== 'FTWG') {
      params.push(user.adminUnitId);
      where += ` AND a.unit_id IN (SELECT id FROM admin_units WHERE path <@ (SELECT path FROM admin_units WHERE id = $1))`;
    }
    const rows = (await this.ds.query(
      `SELECT a.id, a.unit_id, a.recipient_name, a.season, a.npsb_mt, a.urea_mt, a.other_mt, a.received_mt, a.approval_status,
              a.carry_over_npsb_mt, a.carry_over_urea_mt, a.carry_over_other_mt, a.farmers_allocated_at,
              COALESCE(SUM(fa.npsb_qtl), 0)::float AS fa_npsb, COALESCE(SUM(fa.urea_qtl), 0)::float AS fa_urea,
              COALESCE(SUM(fa.other_qtl), 0)::float AS fa_other, COUNT(fa.id)::int AS farmer_count
         FROM quota_allocations a
         LEFT JOIN farmer_allocations fa ON fa.allocation_id = a.id
        WHERE ${where}
        GROUP BY a.id
        ORDER BY a.season DESC, a.recipient_name`,
      params
    )) as Array<Record<string, any>>;

    const entries = rows.map((r) => ({
      allocationId: r.id,
      pcId: r.unit_id,
      pcName: r.recipient_name,
      season: r.season,
      approvalStatus: r.approval_status,
      allocatedMt: { npsb: r.npsb_mt, urea: r.urea_mt, other: r.other_mt },
      givenToFarmersMt: { npsb: r.fa_npsb / MT_TO_QTL, urea: r.fa_urea / MT_TO_QTL, other: r.fa_other / MT_TO_QTL },
      carryOverMt: { npsb: r.carry_over_npsb_mt, urea: r.carry_over_urea_mt, other: r.carry_over_other_mt },
      farmerCount: r.farmer_count,
      farmersAllocatedAt: r.farmers_allocated_at
    }));
    const carryTotal = entries.reduce(
      (s, e) => ({ npsb: s.npsb + e.carryOverMt.npsb, urea: s.urea + e.carryOverMt.urea, other: s.other + e.carryOverMt.other }),
      zero()
    );
    return { entries, carryOverTotalMt: carryTotal };
  }
}
