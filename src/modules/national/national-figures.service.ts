import { Injectable } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, EntityManager, Repository } from "typeorm";
import {
  CarryOverFacility,
  CarryOverStock,
} from "./entities/carry-over.entities";
import { AuthUser } from "../../common/types/auth-user";
import { Errors } from "../../common/utils/errors";
import { round, stamp } from "../../common/utils/helpers";
import { AggregationService } from "../aggregation/aggregation.service";
import { SettingsService } from "../settings/settings.service";

export interface CarryOverUpdate {
  stockMT?: number;
  usableMT?: number;
  expiredMT?: number;
  qcStatus?: string;
  justification?: string;
}

export interface WarehouseTierSummary {
  tier: "CENTRAL" | "REGIONAL_DEPOT" | "UNION_PC";
  label: string;
  usableMT: number;
  expiredMT: number;
  warehouseCount: number;
}

@Injectable()
export class NationalFiguresService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(CarryOverFacility)
    private readonly facilities: Repository<CarryOverFacility>,
    @InjectRepository(CarryOverStock)
    private readonly stocks: Repository<CarryOverStock>,
    private readonly aggregation: AggregationService,
    private readonly settings: SettingsService,
  ) {}

  private async queryWarehouseTiers(): Promise<{
    central: WarehouseTierSummary;
    regionalDepot: WarehouseTierSummary;
    unionPc: WarehouseTierSummary;
  }> {
    try {
      const rows: Array<{
        id: string;
        code: string;
        name: string;
        kind: string;
        sku: string;
        qc_status: string;
        expiry_date: string | null;
        qty: string;
      }> = await this.ds.query(`
        SELECT 
          w.id,
          w.code,
          w.name,
          w.kind,
          p.sku,
          il.qc_status,
          il.expiry_date,
          il.on_hand_quantity::numeric as qty
        FROM inventory_lots il
        JOIN warehouses w ON w.id = il.warehouse_id
        JOIN products p ON p.id = il.product_id
        WHERE w.status = 'ACTIVE'
      `);

      const today = new Date().toISOString().slice(0, 10);
      const tiers = {
        CENTRAL: { usable: 0, expired: 0, whs: new Set<string>() },
        REGIONAL_DEPOT: { usable: 0, expired: 0, whs: new Set<string>() },
        UNION_PC: { usable: 0, expired: 0, whs: new Set<string>() },
      };

      for (const r of rows) {
        const tier: "CENTRAL" | "REGIONAL_DEPOT" | "UNION_PC" =
          r.kind === "CENTRAL_HUB" || r.kind === "PORT"
            ? "CENTRAL"
            : r.kind === "REGIONAL_DEPOT"
              ? "REGIONAL_DEPOT"
              : "UNION_PC";

        const isExpired =
          r.expiry_date && String(r.expiry_date).slice(0, 10) < today;
        const isPassed =
          r.qc_status === "PASSED" ||
          r.qc_status === "PASS" ||
          r.qc_status?.startsWith("PASS");
        const qty = Number(r.qty) || 0;

        tiers[tier].whs.add(r.id);
        if (isPassed && !isExpired) {
          tiers[tier].usable += qty;
        } else {
          tiers[tier].expired += qty;
        }
      }

      return {
        central: {
          tier: "CENTRAL",
          label: "Central Strategic Warehouses & Hubs",
          usableMT: round(tiers.CENTRAL.usable, 2),
          expiredMT: round(tiers.CENTRAL.expired, 2),
          warehouseCount: tiers.CENTRAL.whs.size,
        },
        regionalDepot: {
          tier: "REGIONAL_DEPOT",
          label: "Regional Buffer Depots",
          usableMT: round(tiers.REGIONAL_DEPOT.usable, 2),
          expiredMT: round(tiers.REGIONAL_DEPOT.expired, 2),
          warehouseCount: tiers.REGIONAL_DEPOT.whs.size,
        },
        unionPc: {
          tier: "UNION_PC",
          label: "Cooperative Union & PC Stores",
          usableMT: round(tiers.UNION_PC.usable, 2),
          expiredMT: round(tiers.UNION_PC.expired, 2),
          warehouseCount: tiers.UNION_PC.whs.size,
        },
      };
    } catch {
      return {
        central: {
          tier: "CENTRAL",
          label: "Central Strategic Warehouses & Hubs",
          usableMT: 0,
          expiredMT: 0,
          warehouseCount: 0,
        },
        regionalDepot: {
          tier: "REGIONAL_DEPOT",
          label: "Regional Buffer Depots",
          usableMT: 0,
          expiredMT: 0,
          warehouseCount: 0,
        },
        unionPc: {
          tier: "UNION_PC",
          label: "Cooperative Union & PC Stores",
          usableMT: 0,
          expiredMT: 0,
          warehouseCount: 0,
        },
      };
    }
  }

  async carryOver() {
    const facilities = await this.facilities.find({ order: { sort: "ASC" } });
    const fert = await this.stocks.find({ order: { sort: "ASC" } });
    const warehouseTiers = await this.queryWarehouseTiers();

    return {
      totalUsableMT: round(
        fert.reduce((s, f) => s + f.usableMt, 0),
        2,
      ),
      totalExpiredSubstandardMT: round(
        fert.reduce((s, f) => s + f.expiredMt, 0),
        2,
      ),
      byFacilityType: facilities.map((f) => ({
        id: f.id,
        facility: f.facility,
        usableMT: f.usableMt,
        unverifiedMT: f.unverifiedMt,
        qcPassPercent: f.qcPassPercent,
      })),
      byFertilizer: fert.map((f) => ({
        type: f.type,
        stockMT: f.stockMt,
        usableMT: f.usableMt,
        expiredMT: f.expiredMt,
        qcStatus: f.qcStatus,
        updatedAt: stamp(f.updatedAt),
      })),
      warehouseTiers,
      warehouseBreakdown: [
        warehouseTiers.central,
        warehouseTiers.regionalDepot,
        warehouseTiers.unionPc,
      ],
    };
  }

  private async procurementScheduleFor(net: number) {
    const raw = await this.settings.get<number[]>("procurementWindows", [40, 35, 25]);
    const pcts =
      Array.isArray(raw) && raw.length === 3 && raw.every((n) => typeof n === "number" && n >= 0)
        ? raw
        : [40, 35, 25];
    const [p1, p2, p3] = pcts;
    return [
      {
        window: 1,
        label: `Window 1: Early Tender (${p1}%)`,
        pct: p1,
        targetDate: "Q1 (Nov–Dec)",
        mt: Number(((net * p1) / 100).toFixed(2)),
        status: "SCHEDULED",
      },
      {
        window: 2,
        label: `Window 2: Main Shipment (${p2}%)`,
        pct: p2,
        targetDate: "Q2 (Jan–Feb)",
        mt: Number(((net * p2) / 100).toFixed(2)),
        status: "PLANNED",
      },
      {
        window: 3,
        label: `Window 3: Reserve Top-Up (${p3}%)`,
        pct: p3,
        targetDate: "Q3 (Mar–Apr)",
        mt: Number(((net * p3) / 100).toFixed(2)),
        status: "CONTINGENCY",
      },
    ];
  }

  /** Total regional quota allocated for the season (null when nothing is allocated yet). */
  private async allocatedQuota(season: string, seasonCode: string) {
    try {
      const rows: Array<{ npsb: string; urea: string; other: string; n: string }> =
        await this.ds.query(
          `SELECT COALESCE(SUM(npsb_mt),0) AS npsb, COALESCE(SUM(urea_mt),0) AS urea,
                  COALESCE(SUM(other_mt),0) AS other, COUNT(*) AS n
           FROM quota_allocations
           WHERE level = 'REGION' AND (season = $1 OR season = $2)`,
          [season, seasonCode],
        );
      const r = rows[0];
      if (!r || Number(r.n) === 0) return null;
      const npsb = Number(r.npsb) || 0;
      const urea = Number(r.urea) || 0;
      const other = Number(r.other) || 0;
      return { NPSB: npsb, UREA: urea, OTHER: other, total: round(npsb + urea + other, 2) };
    } catch {
      return null;
    }
  }

  async netImport(seasonId?: string) {
    const summary = await this.aggregation.nationalSummary(seasonId);
    const co = await this.carryOver();
    const demand = summary.grossNationalDemandMT;
    const quota = await this.allocatedQuota(summary.season, summary.seasonCode);
    // Before allocation: demand is the base. After allocation: the (adjusted) quota is the base.
    const basis: "DEMAND" | "QUOTA" = quota && quota.total > 0 ? "QUOTA" : "DEMAND";
    const gross = basis === "QUOTA" ? quota!.total : demand;
    const usable = Object.fromEntries(
      co.byFertilizer.map((f) => [f.type.toUpperCase(), f.usableMT]),
    ) as Record<string, number>;

    const usableNpsb = (usable.NPSB || 0) + (usable.NPS || 0);
    const usableUrea = usable.UREA || 0;
    const usableOther = Math.max(
      0,
      round(co.totalUsableMT - usableNpsb - usableUrea, 2),
    );
    const net = Math.max(0, round(gross - co.totalUsableMT, 2));
    const g =
      basis === "QUOTA"
        ? { NPSB: quota!.NPSB, UREA: quota!.UREA, OTHER: quota!.OTHER }
        : summary.byFertilizer;

    return {
      season: summary.season,
      seasonCode: summary.seasonCode,
      basis,
      basisLabel:
        basis === "QUOTA"
          ? "Final (based on allocated quota)"
          : "Estimated (based on demand)",
      formula:
        basis === "QUOTA"
          ? "Net Import Requirement = max(0, Total Allocated Quota - Usable Carry-Over Stock)"
          : "Net Import Requirement = max(0, Gross National Demand - Usable Carry-Over Stock)",
      demandMT: demand,
      allocatedQuotaMT: quota ? quota.total : null,
      unmetDemandMT: quota ? Math.max(0, round(demand - quota.total, 2)) : null,
      baseMT: gross,
      grossNationalDemandMT: gross,
      usableCarryOverMT: co.totalUsableMT,
      excludedExpiredSubstandardMT: co.totalExpiredSubstandardMT,
      netImportRequirementMT: net,
      byFertilizer: {
        NPSB: {
          grossMT: g.NPSB,
          usableCarryOverMT: usableNpsb,
          netImportMT: Math.max(0, round(g.NPSB - usableNpsb, 2)),
        },
        UREA: {
          grossMT: g.UREA,
          usableCarryOverMT: usableUrea,
          netImportMT: Math.max(0, round(g.UREA - usableUrea, 2)),
        },
        OTHER: {
          grossMT: g.OTHER,
          usableCarryOverMT: usableOther,
          netImportMT: Math.max(0, round(g.OTHER - usableOther, 2)),
        },
      },
      suggestedProcurementSchedule: await this.procurementScheduleFor(net),
      procurementPhasing: await this.procurementScheduleFor(net),
      reconciliation: summary.reconciliation,
      dataCompleteness: summary.dataCompleteness,
    };
  }

  async updateCarryOver(
    user: AuthUser,
    type: string,
    changes: CarryOverUpdate,
    manager?: EntityManager,
  ) {
    const repo = manager ? manager.getRepository(CarryOverStock) : this.stocks;
    const normalizedType = type.trim().toUpperCase();
    const before = await repo.findOne({
      where: [{ type: normalizedType }, { type: type.trim() }],
    });
    if (!before) throw Errors.notFound("Carry-over fertilizer line");

    const next = {
      stockMt: changes.stockMT !== undefined ? changes.stockMT : before.stockMt,
      usableMt:
        changes.usableMT !== undefined ? changes.usableMT : before.usableMt,
      expiredMt:
        changes.expiredMT !== undefined ? changes.expiredMT : before.expiredMt,
      qcStatus:
        changes.qcStatus !== undefined ? changes.qcStatus : before.qcStatus,
    };

    if (next.usableMt + next.expiredMt > next.stockMt + 0.001) {
      throw Errors.unprocessable("usableMT + expiredMT cannot exceed stockMT");
    }

    const changePct = before.usableMt
      ? (Math.abs(next.usableMt - before.usableMt) / before.usableMt) * 100
      : next.usableMt > 0
        ? 100
        : 0;

    if (changePct > 10.0 && (!changes.justification || !changes.justification.trim())) {
      throw Errors.unprocessable(
        "Justification is required for significant carry-over adjustments (>10%)",
      );
    }

    await repo.update({ type: before.type }, { ...next, updatedBy: user.name });

    return {
      before: {
        stockMT: before.stockMt,
        usableMT: before.usableMt,
        expiredMT: before.expiredMt,
        qcStatus: before.qcStatus,
      },
      after: {
        stockMT: next.stockMt,
        usableMT: next.usableMt,
        expiredMT: next.expiredMt,
        qcStatus: next.qcStatus,
      },
      changePct: round(changePct, 1),
    };
  }
}
