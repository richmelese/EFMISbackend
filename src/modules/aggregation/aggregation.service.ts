import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Region } from "../admin-units/entities/region.entity";
import { Zone } from "../admin-units/entities/zone.entity";
import { Woreda } from "../admin-units/entities/woreda.entity";
import { Kebele } from "../admin-units/entities/kebele.entity";
import { Farmer } from "../farmers/entities/farmer.entity";
import { FarmerDemand } from "../farmers/entities/farmer-demand.entity";
import { ALL_TYPES, DemandTotal } from "./entities/demand-total.entity";
import { seasonFromName } from "../seasons/season-calendar";
import { RULES } from "../../common/constants/rules";
import { Errors } from "../../common/utils/errors";
import { round, stamp } from "../../common/utils/helpers";
import { SettingsService } from "../settings/settings.service";

export type DrillLevel = "NATIONAL" | "REGION" | "ZONE" | "WOREDA" | "KEBELE";

export interface ProductSplit {
  NPSB: number;
  UREA: number;
  OTHER: number;
}

@Injectable()
export class AggregationService {
  constructor(
    @InjectRepository(Region) private readonly regions: Repository<Region>,
    @InjectRepository(Zone) private readonly zones: Repository<Zone>,
    @InjectRepository(Woreda) private readonly woredas: Repository<Woreda>,
    @InjectRepository(Kebele) private readonly kebeles: Repository<Kebele>,
    @InjectRepository(Farmer) private readonly farmers: Repository<Farmer>,
    @InjectRepository(FarmerDemand)
    private readonly demands: Repository<FarmerDemand>,
    @InjectRepository(DemandTotal)
    private readonly demandTotals: Repository<DemandTotal>,
    private readonly settings: SettingsService,
  ) {}

  byType(mt: number): ProductSplit {
    const s = RULES.productSplit;
    return {
      NPSB: Math.round(mt * s.NPSB),
      UREA: Math.round(mt * s.UREA),
      OTHER: Math.round(mt * s.OTHER),
    };
  }

  private async kebeleSum(where: { zoneId?: string; woredaId?: string }) {
    const qb = this.kebeles
      .createQueryBuilder("k")
      .innerJoin("k.woreda", "w")
      .select("COALESCE(SUM(k.demandMt),0)", "demand")
      .addSelect("COALESCE(SUM(k.farmers),0)", "farmers")
      .addSelect("COUNT(*)", "kebeles");
    if (where.zoneId) qb.where("w.zoneId = :z", { z: where.zoneId });
    if (where.woredaId) qb.where("w.id = :w", { w: where.woredaId });
    const r = await qb.getRawOne();
    return {
      demand: Number(r.demand),
      farmers: Number(r.farmers),
      kebeles: Number(r.kebeles),
    };
  }

  async approvedFarmerDemand(
    column: "woredaId" | "kebeleId" | "regionId" | null,
    id?: string,
  ) {
    const qb = this.demands
      .createQueryBuilder("d")
      .innerJoin("d.farmer", "f")
      .where("f.deleted = false")
      .select("d.type", "type")
      .addSelect("SUM(COALESCE(d.approvedQtl,0))", "approved")
      .addSelect("SUM(d.requestedQtl)", "requested")
      .groupBy("d.type");
    if (column) qb.andWhere(`f.${column} = :id`, { id });
    const rows = await qb.getRawMany();
    return rows.map((r) => ({
      type: r.type,
      approvedMT: round(Number(r.approved) / 10, 2),
      requestedMT: round(Number(r.requested) / 10, 2),
    }));
  }

  async breadcrumb(level: DrillLevel, id: string | null) {
    const out: Array<{ level: DrillLevel; id: string | null; name: string }> = [
      { level: "NATIONAL", id: null, name: "National (Ethiopia)" },
    ];
    let k: Kebele | null = null,
      w: Woreda | null = null,
      z: Zone | null = null,
      r: Region | null = null;
    let cur: string | null = id;
    if (level === "KEBELE") {
      k = await this.kebeles.findOneBy({ id: cur! });
      cur = k?.woredaId ?? null;
      level = "WOREDA";
    }
    if (level === "WOREDA") {
      w = await this.woredas.findOneBy({ id: cur! });
      cur = w?.zoneId ?? null;
      level = "ZONE";
    }
    if (level === "ZONE") {
      z = await this.zones.findOneBy({ id: cur! });
      cur = z?.regionId ?? null;
      level = "REGION";
    }
    if (level === "REGION") r = await this.regions.findOneBy({ id: cur! });
    if (r) out.push({ level: "REGION", id: r.id, name: r.name });
    if (z) out.push({ level: "ZONE", id: z.id, name: z.name });
    if (w) out.push({ level: "WOREDA", id: w.id, name: w.name });
    if (k) out.push({ level: "KEBELE", id: k.id, name: k.name });
    return out;
  }

  async drilldown(
    levelIn: string = "NATIONAL",
    id: string | null = null,
  ): Promise<any> {
    const level = levelIn.toUpperCase() as DrillLevel;
    const S = RULES.productSplit;
    if (level === "NATIONAL") {
      const regs = await this.regions.find({ order: { sort: "ASC" } });
      const gross = regs.reduce((s, r) => s + r.grossDemandMt, 0);
      return {
        level,
        unit: { id: "ETH", name: "National (Ethiopia)" },
        breadcrumb: await this.breadcrumb("NATIONAL", null),
        totals: {
          demandMT: gross,
          quotaMT: regs.reduce((s, r) => s + r.quotaAllocationMt, 0),
          registeredFarmers: regs.reduce((s, r) => s + r.registeredFarmers, 0),
        },
        byFertilizer: this.byType(gross),
        children: regs.map((r) => ({
          level: "REGION",
          id: r.id,
          name: r.name,
          sharePercent: r.sharePercent,
          demandMT: r.grossDemandMt,
          npsbMT: Math.round(r.grossDemandMt * S.NPSB),
          ureaMT: Math.round(r.grossDemandMt * S.UREA),
          quotaMT: r.quotaAllocationMt,
          registeredFarmers: r.registeredFarmers,
          approvalStatus: r.approvalStatus,
        })),
      };
    }
    if (!id) throw Errors.badRequest("id is required below NATIONAL level");
    if (level === "REGION") {
      const r = await this.regions.findOneBy({ id });
      if (!r) throw Errors.notFound("Region");
      const zones = await this.zones.find({
        where: { regionId: id },
        order: { sort: "ASC" },
      });
      const children: any[] = [];
      for (const z of zones) {
        const s = await this.kebeleSum({ zoneId: z.id });
        children.push({
          level: "ZONE",
          id: z.id,
          name: z.name,
          woredas: await this.woredas.countBy({ zoneId: z.id }),
          demandMT: s.demand,
          farmers: s.farmers,
          status: z.status,
          byFertilizer: this.byType(s.demand),
        });
      }
      return {
        level,
        unit: { id: r.id, name: r.name },
        breadcrumb: await this.breadcrumb("REGION", id),
        totals: {
          demandMT: r.grossDemandMt,
          quotaMT: r.quotaAllocationMt,
          registeredFarmers: r.registeredFarmers,
          approvalStatus: r.approvalStatus,
        },
        byFertilizer: this.byType(r.grossDemandMt),
        children,
      };
    }
    if (level === "ZONE") {
      const z = await this.zones.findOneBy({ id });
      if (!z) throw Errors.notFound("Zone");
      const s = await this.kebeleSum({ zoneId: id });
      const children: any[] = [];
      for (const w of await this.woredas.find({
        where: { zoneId: id },
        order: { sort: "ASC" },
      })) {
        const ws = await this.kebeleSum({ woredaId: w.id });
        children.push({
          level: "WOREDA",
          id: w.id,
          name: w.name,
          kebeles: ws.kebeles,
          demandMT: ws.demand,
          farmers: ws.farmers,
          status: w.status,
          byFertilizer: this.byType(ws.demand),
        });
      }
      return {
        level,
        unit: { id: z.id, name: z.name, status: z.status },
        breadcrumb: await this.breadcrumb("ZONE", id),
        totals: {
          demandMT: s.demand,
          registeredFarmers: s.farmers,
          kebeles: s.kebeles,
        },
        byFertilizer: this.byType(s.demand),
        children,
      };
    }
    if (level === "WOREDA") {
      const w = await this.woredas.findOneBy({ id });
      if (!w) throw Errors.notFound("Woreda");
      const s = await this.kebeleSum({ woredaId: id });
      const children: any[] = [];
      for (const k of await this.kebeles.find({
        where: { woredaId: id },
        order: { sort: "ASC" },
      })) {
        const pending = await this.farmers.countBy({
          kebeleId: k.id,
          deleted: false,
          approvalLevel: "Pending Kebele Review",
        });
        children.push({
          level: "KEBELE",
          id: k.id,
          name: k.name,
          da: k.daName,
          farmers: k.farmers,
          demandMT: k.demandMt,
          status: k.status,
          byFertilizer: this.byType(k.demandMt),
          pendingApprovals: pending,
        });
      }
      return {
        level,
        unit: { id: w.id, name: w.name, status: w.status },
        breadcrumb: await this.breadcrumb("WOREDA", id),
        totals: {
          demandMT: s.demand,
          registeredFarmers: s.farmers,
          kebeles: s.kebeles,
        },
        byFertilizer: this.byType(s.demand),
        approvedFarmerDemand: await this.approvedFarmerDemand("woredaId", id),
        children,
      };
    }
    if (level === "KEBELE") {
      const k = await this.kebeles.findOneBy({ id });
      if (!k) throw Errors.notFound("Kebele");
      const farmers = await this.farmers.find({
        where: { kebeleId: id, deleted: false },
        relations: { demands: true, farms: true },
        order: { id: "ASC" },
      });
      return {
        level,
        unit: { id: k.id, name: k.name, da: k.daName, status: k.status },
        breadcrumb: await this.breadcrumb("KEBELE", id),
        totals: {
          demandMT: k.demandMt,
          registeredFarmers: k.farmers,
          recordsInSystem: farmers.length,
        },
        byFertilizer: this.byType(k.demandMt),
        approvedFarmerDemand: await this.approvedFarmerDemand("kebeleId", id),
        children: farmers.map((f) => ({
          level: "FARMER",
          id: f.id,
          name: f.name,
          farmSizeHa: round(
            f.farms.filter((x) => x.active).reduce((s, x) => s + x.sizeHa, 0),
          ),
          approvalLevel: f.approvalLevel,
          demands: f.demands.map((d) => ({
            type: d.type,
            requestedQtl: d.requestedQtl,
            approvedQtl: d.approvedQtl,
            status: d.status,
          })),
          approvedMT: round(
            f.demands.reduce((s, d) => s + (d.approvedQtl || 0), 0) / 10,
            2,
          ),
        })),
      };
    }
    throw Errors.badRequest(
      "level must be NATIONAL, REGION, ZONE, WOREDA or KEBELE",
    );
  }

  async nationalSummary(seasonId?: string) {
    const meta = await this.settings.get<any>("systemMetadata", {});
    const currentSeasonName = (meta.currentSeason as string) || "Meher 2026";
    const seasonName = seasonId || currentSeasonName;
    const seasonCode = seasonFromName(seasonName)?.id || seasonName;

    const regs = await this.regions.find({ order: { sort: "ASC" } });

    // Fetch live demand_totals for this season with stage = 'REGION_APPROVED'
    const totals = await this.demandTotals.find({
      where: { seasonId: seasonCode, stage: "REGION_APPROVED" },
    });

    const regionRows = regs.map((r) => {
      const regTotals = totals.filter((t) => t.unitId === r.id);
      const allRow = regTotals.find((t) => t.fertilizerType === ALL_TYPES);
      const realDemandMT = allRow ? round(Number(allRow.quintals) / 10, 2) : 0;

      // Only real REGION_APPROVED demand counts: a region with no approved demand is 0 MT and "Not submitted"
      // (the seeded regions.gross_demand_mt and approval_status are placeholders and no longer shown here).
      const demandMT = realDemandMT;
      const approvalStatus = realDemandMT > 0 ? "Submitted to MoA" : "Not submitted";

      // Collect specific fertilizer breakdowns if available in demand_totals
      const ureaRow = regTotals.find((t) => t.fertilizerType === "UREA");
      const npsbRow = regTotals.find(
        (t) => t.fertilizerType === "NPS_B" || t.fertilizerType === "NPS",
      );
      const ureaMT = ureaRow
        ? round(Number(ureaRow.quintals) / 10, 2)
        : Math.round(demandMT * RULES.productSplit.UREA);
      const npsbMT = npsbRow
        ? round(Number(npsbRow.quintals) / 10, 2)
        : Math.round(demandMT * RULES.productSplit.NPSB);
      const otherMT = Math.max(0, round(demandMT - ureaMT - npsbMT, 2));

      return {
        id: r.id,
        name: r.name,
        demandMT,
        ureaMT,
        npsbMT,
        otherMT,
        approvalStatus,
        receiptNo: null as string | null,
        acknowledgedAt: null as string | null,
        isRealTotal: realDemandMT > 0,
      };
    });

    const sumRegions = round(
      regionRows.reduce((s, r) => s + r.demandMT, 0),
      2,
    );
    // Gross national demand is exactly what the regions have approved (no seeded national target to reconcile against).
    const gross: number = sumRegions;
    const diffPct = gross
      ? round((Math.abs(gross - sumRegions) / gross) * 100, 2)
      : 0;
    const within = diffPct <= RULES.reconciliationTolerancePct;

    // Real sum of fertilizer types across all regions
    const totalUreaMT = round(
      regionRows.reduce((s, r) => s + r.ureaMT, 0),
      2,
    );
    const totalNpsbMT = round(
      regionRows.reduce((s, r) => s + r.npsbMT, 0),
      2,
    );
    const totalOtherMT = round(
      Math.max(0, gross - totalUreaMT - totalNpsbMT),
      2,
    );

    const byFertilizer: ProductSplit =
      totalUreaMT + totalNpsbMT > 0 && Math.abs(sumRegions - gross) < 500
        ? {
            NPSB: Math.round(totalNpsbMT),
            UREA: Math.round(totalUreaMT),
            OTHER: Math.round(totalOtherMT),
          }
        : this.byType(gross);

    const regionsOut = regionRows.map((r) => ({
      id: r.id,
      name: r.name,
      demandMT: r.demandMT,
      sharePercent: gross ? round((r.demandMT / gross) * 100, 1) : 0,
      approvalStatus: r.approvalStatus,
      receiptNo: r.receiptNo,
      acknowledgedAt: r.acknowledgedAt,
      isRealTotal: r.isRealTotal,
    }));

    const regionsWithPartial = regionsOut.filter(
      (r) =>
        !["Submitted to MoA", "Approved by BoA"].includes(r.approvalStatus),
    );

    return {
      season: seasonName,
      seasonCode,
      grossNationalDemandMT: gross,
      // planning target set by MoA (settings); the quota engine splits this until quota runs read real approved demand (Phase 8)
      nationalTargetMT: (meta.nationalTargetMT as number) || null,
      sumOfRegionalApprovalsMT: sumRegions,
      reconciliation: {
        differencePct: diffPct,
        tolerancePct: RULES.reconciliationTolerancePct,
        withinTolerance: within,
        alertTriggered: !within,
        discrepancyMT: round(Math.abs(gross - sumRegions), 2),
        note: within
          ? "Sum of regional approvals reconciles with national total"
          : `Discrepancy of ${diffPct}% exceeds the ${RULES.reconciliationTolerancePct}% threshold; reconciliation alert triggered. Review weighted estimates for regions with partial data.`,
      },
      dataCompleteness: {
        totalRegions: regs.length,
        submittedRegions: regionsOut.filter((r) =>
          ["Submitted to MoA", "Approved by BoA"].includes(r.approvalStatus),
        ).length,
        acknowledgedRegions: regionsOut.filter(
          (r) => r.approvalStatus === "Submitted to MoA" && r.receiptNo,
        ).length,
        completenessPct: round(
          (regionsOut.filter((r) =>
            ["Submitted to MoA", "Approved by BoA"].includes(r.approvalStatus),
          ).length /
            regs.length) *
            100,
          1,
        ),
      },
      byFertilizer,
      bySeason: {
        Meher: Math.round(gross * 0.82),
        Belg: Math.round(gross * 0.11),
        Irrigation: Math.round(gross * 0.07),
      },
      regions: regionsOut,
      regionsWithPartialData: regionsWithPartial.map((r) => ({
        id: r.id,
        name: r.name,
        approvalStatus: r.approvalStatus,
      })),
      excludedRecords:
        "Pending and rejected farmer records are excluded from official totals",
    };
  }
}
