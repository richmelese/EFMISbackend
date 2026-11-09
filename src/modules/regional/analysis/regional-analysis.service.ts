import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RULES } from '../../../common/constants/rules';
import { round } from '../../../common/utils/helpers';
import { Errors } from '../../../common/utils/errors';
import { AdminUnit } from '../../admin-units/entities/admin-unit.entity';
import { AdminUnitsService } from '../../admin-units/admin-units.service';
import { ALL_TYPES, DemandTotal, TotalStage } from '../../aggregation/entities/demand-total.entity';
import { AlertsService } from '../../alerts/alerts.service';
import { NsisAdapter, SoilProfileDto } from '../../external/nsis/nsis.adapter';
import { WeatherAdapter, WeatherRiskDto } from '../../external/weather/weather.adapter';
import { SeasonsService } from '../../seasons/seasons.service';

/** Map layers: soil profile / weather field shown per unit. DEMAND_VS_SOIL is the difference % itself. */
export const OVERLAY_LAYERS = ['N_DEFICIENCY', 'P_DEFICIENCY', 'S_DEFICIENCY', 'B_DEFICIENCY', 'ZN_DEFICIENCY', 'K_DEFICIENCY', 'SOIL_PH', 'DROUGHT_RISK', 'DEMAND_VS_SOIL'] as const;
export type OverlayLayer = (typeof OVERLAY_LAYERS)[number];

export type Suggestion = 'INCREASE' | 'DECREASE' | 'MAINTAIN';
export type DecisionStatus = 'READY_TO_APPROVE' | 'FLAGGED_FOR_ADJUSTMENT' | 'RETURN_FOR_VERIFICATION';
export type NutrientBalance = 'BALANCED' | 'HIGH_UREA' | 'HIGH_BASAL';
export type IntensityStatus = 'NORMAL' | 'EXCESSIVE' | 'DEFICIENT';

/** Demand and soil sample coverage of one unit; `soilNeed*` is null when NSIS has no data for it. */
export interface OverlayUnit {
  unitId: string;
  name: string;
  parentId: string | null;
  demandQtl: number;
  farmAreaHa: number;
  demandKgPerHa: number | null;
  soilNeedQtl: number | null;
  soilNeedKgPerHa: number | null;
  differencePct: number | null;
  flagged: boolean;
  suggestion: Suggestion | null;
  basis: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  hotspot: boolean;
  layerValue: number | null;
  droughtRisk: string | null;
  soilSource: string | null;
  soilUpdated: string | null;
  dataVersion: string | null;
  byType: Record<'NPSB' | 'UREA', { demandQtl: number; needQtl: number | null }>;
  ureaToBasalRatio?: number | null;
  nutrientBalance?: NutrientBalance | null;
  growthPct?: number | null;
  intensityStatus?: IntensityStatus | null;
  decisionStatus?: DecisionStatus;
  riskFlags?: string[];
}

const LAYER_VALUE: Record<string, (p: SoilProfileDto, w: WeatherRiskDto | null) => number | null> = {
  N_DEFICIENCY: p => p.deficiencies.N,
  P_DEFICIENCY: p => p.deficiencies.P,
  S_DEFICIENCY: p => p.deficiencies.S,
  B_DEFICIENCY: p => p.deficiencies.B,
  ZN_DEFICIENCY: p => p.deficiencies.Zn,
  K_DEFICIENCY: p => p.deficiencies.K,
  SOIL_PH: p => p.acidity.averagePh,
  DROUGHT_RISK: (_p, w) => w?.rainfallAnomalyPct ?? null
};

export const confidenceOf = (soilCores: number): 'HIGH' | 'MEDIUM' | 'LOW' => (soilCores >= 200 ? 'HIGH' : soilCores >= 100 ? 'MEDIUM' : 'LOW');

export const suggestionOf = (differencePct: number): Suggestion =>
  differencePct > RULES.anomalyThresholdPct ? 'DECREASE' : differencePct < -RULES.anomalyThresholdPct ? 'INCREASE' : 'MAINTAIN';

export const intensityStatusOf = (kgPerHa: number | null): IntensityStatus | null => {
  if (kgPerHa === null || kgPerHa <= 0) return null;
  if (kgPerHa > 350) return 'EXCESSIVE';
  if (kgPerHa < 50) return 'DEFICIENT';
  return 'NORMAL';
};

export const nutrientBalanceOf = (urea: number, basal: number): { ratio: number | null; balance: NutrientBalance | null } => {
  if (urea <= 0 && basal <= 0) return { ratio: null, balance: null };
  const ratio = basal > 0 ? round(urea / basal, 2) : (urea > 0 ? 99.9 : null);
  let balance: NutrientBalance = 'BALANCED';
  if (ratio === null || ratio > 2.0) balance = 'HIGH_UREA';
  else if (ratio < 0.5) balance = 'HIGH_BASAL';
  return { ratio, balance };
};

export const decisionStatusOf = (intensity: IntensityStatus | null, growthPct: number | null, riskFlags: string[]): DecisionStatus => {
  if (intensity === 'EXCESSIVE' || (growthPct !== null && growthPct > 70)) return 'RETURN_FOR_VERIFICATION';
  if (riskFlags.length > 0) return 'FLAGGED_FOR_ADJUSTMENT';
  return 'READY_TO_APPROVE';
};

/** Low-fertility soil: phosphorus-starved or strongly acidic. */
const lowFertility = (p: SoilProfileDto) => p.deficiencies.P >= 70 || p.acidity.acidicAreaPct >= 40;

/** REQ-1.2-005 / 1.3-002: approved demand against NSIS soil need (soil overlay) and multi-season trends. */
@Injectable()
export class RegionalAnalysisService {
  private readonly logger = new Logger('RegionalAnalysis');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly adminUnits: AdminUnitsService,
    private readonly nsis: NsisAdapter,
    private readonly weather: WeatherAdapter,
    private readonly alerts: AlertsService,
    private readonly seasons: SeasonsService
  ) {}

  /** The units analysed: the region's zones, or the woredas below them. */
  async unitsAt(region: AdminUnit, level: 'zone' | 'woreda'): Promise<AdminUnit[]> {
    const zones = await this.adminUnits.activeChildren(region.id);
    if (level === 'zone') return zones;
    return (await Promise.all(zones.map(z => this.adminUnits.activeChildren(z.id)))).flat();
  }

  /** Soil profile with fallback to the last cached answer when NSIS is unreachable (REQ-1.5-001). */
  private async soilOf(unitId: string, region: AdminUnit): Promise<SoilProfileDto | null> {
    try {
      return await this.nsis.getProfile(unitId);
    } catch (err) {
      this.logger.warn(`NSIS unavailable for ${unitId}: ${(err as Error).message}`);
      await this.alerts.raise({
        severity: 'MEDIUM_YELLOW', category: 'Integration', affectedArea: 'NSIS', unitId: region.id,
        title: `NSIS soil data unavailable for ${region.name}`, trigger: (err as Error).message,
        sourceType: 'NSIS', sourceId: region.id, dedupeKey: `NSIS-DOWN:${region.id}`, notifyRoles: ['MOA'],
        actionRequired: 'Check the NSIS connection; the last cached soil data is used meanwhile'
      });
      return this.nsis.cached(unitId);
    }
  }

  private async weatherOf(unitId: string): Promise<WeatherRiskDto | null> {
    try {
      return await this.weather.getRisk(unitId);
    } catch {
      return this.weather.cached(unitId);
    }
  }

  /**
   * Registered area (ha) per zone and woreda, using the best available zone packages:
   * submitted (SUBMITTED) zone packages are included so the analysis is available
   * before the region approves them — which is the whole point of the soil overlay.
   */
  private async farmAreas(zoneIds: string[], seasonId: string): Promise<Map<string, number>> {
    const rows: Array<{ unit_id: string; ha: string }> = await this.ds.query(
      `WITH fr AS (
         SELECT DISTINCT z.admin_unit_id AS zone_id, w.admin_unit_id AS woreda_id, pm.farmer_id
         FROM demand_packages z
         JOIN demand_package_members zm ON zm.package_id = z.id AND zm.child_package_id IS NOT NULL AND zm.released_at IS NULL
         JOIN demand_packages w ON w.id = zm.child_package_id AND w.status = 'APPROVED'
         JOIN demand_package_members wm ON wm.package_id = w.id AND wm.child_package_id IS NOT NULL AND wm.released_at IS NULL
         JOIN demand_packages k ON k.id = wm.child_package_id AND k.status = 'APPROVED'
         JOIN demand_package_members pm ON pm.package_id = k.id AND pm.farmer_id IS NOT NULL
         WHERE z.season_id = $1 AND z.unit_type = 'ZONE'
           AND z.status IN ('APPROVED', 'SUBMITTED')
           AND z.admin_unit_id = ANY($2)
       )
       SELECT u AS unit_id, SUM(fm.size_ha) AS ha
       FROM fr JOIN farms fm ON fm.farmer_id = fr.farmer_id AND fm.active
       CROSS JOIN LATERAL unnest(ARRAY[fr.zone_id, fr.woreda_id]) AS u
       GROUP BY u`,
      [seasonId, zoneIds]
    );
    return new Map(rows.map(r => [r.unit_id, Number(r.ha)]));
  }

  async soilOverlay(region: AdminUnit, seasonId: string, layerQ: string | undefined, level: 'zone' | 'woreda' = 'zone') {
    const layer = String(layerQ || 'P_DEFICIENCY').toUpperCase() as OverlayLayer;
    if (!OVERLAY_LAYERS.includes(layer)) throw Errors.badRequest(`layer must be one of ${OVERLAY_LAYERS.join(', ')}`);

    const units = await this.unitsAt(region, level);
    const ids = units.map(u => u.id);

    /**
     * Use the best available demand stage so the analysis is useful BEFORE the
     * region approves zone packages (which is exactly when the expert needs it).
     * Priority: REGION_APPROVED > ZONE_APPROVED.
     * If some units have REGION_APPROVED and some only ZONE_APPROVED, each unit
     * uses its best available row (the query picks the highest-priority stage per unit).
     */
    const STAGE_PRIORITY: TotalStage[] = ['REGION_APPROVED', 'ZONE_APPROVED'];
    const allTotals = await this.ds.getRepository(DemandTotal).createQueryBuilder('t')
      .where('t.seasonId = :seasonId AND t.stage IN (:...stages) AND t.unitId IN (:...ids)',
        { seasonId, stages: STAGE_PRIORITY, ids: ids.length ? ids : [''] })
      .getMany();

    // For each (unitId, fertilizerType) keep only the highest-priority stage row.
    const stageRank = (s: TotalStage) => STAGE_PRIORITY.indexOf(s);
    const bestMap = new Map<string, DemandTotal>();
    for (const t of allTotals) {
      const key = `${t.unitId}::${t.fertilizerType}`;
      const existing = bestMap.get(key);
      if (!existing || stageRank(t.stage) < stageRank(existing.stage)) bestMap.set(key, t);
    }
    const totals = [...bestMap.values()];

    // Determine effective stage used (for the UI notice)
    const hasRegionApproved = totals.some(t => t.stage === 'REGION_APPROVED');
    const demandStage: TotalStage = hasRegionApproved ? 'REGION_APPROVED' : 'ZONE_APPROVED';

    const areas = await this.farmAreas((await this.adminUnits.activeChildren(region.id)).map(z => z.id), seasonId);
    const isBasal = (t: string) => {
      const norm = (t || '').replace(/[^A-Z0-9]/g, '').toUpperCase();
      return norm === 'NPS' || norm === 'NPSB' || norm === 'DAP' || norm.startsWith('NPK');
    };
    const isUrea = (t: string) => (t || '').trim().toUpperCase() === 'UREA';
    const qtl = (unitId: string, ...types: string[]) =>
      totals
        .filter(t => t.unitId === unitId && types.some(type => {
          if (type === 'NPSB' || type === 'NPS_B') {
            return t.fertilizerType === 'NPSB' || t.fertilizerType === 'NPS_B' || t.fertilizerType === 'NPS';
          }
          return t.fertilizerType === type;
        }))
        .reduce((sum, t) => sum + Number(t.quintals ?? 0), 0);

    // Historical comparison: previous season total demand for growth spike detection
    const allSeasons = await this.seasons.list();
    const curSeasonIdx = allSeasons.findIndex(s => s.id === seasonId);
    const prevSeason = curSeasonIdx >= 0 && curSeasonIdx < allSeasons.length - 1 ? allSeasons[curSeasonIdx + 1] : null;

    const prevTotalsMap = new Map<string, number>();
    if (prevSeason) {
      const prevTotals = await this.ds.getRepository(DemandTotal).createQueryBuilder('t')
        .where('t.seasonId = :prevSeasonId AND t.fertilizerType = :type AND t.unitId IN (:...ids)',
          { prevSeasonId: prevSeason.id, type: ALL_TYPES, ids: ids.length ? ids : [''] })
        .getMany();
      for (const pt of prevTotals) {
        prevTotalsMap.set(pt.unitId, Number(pt.quintals));
      }
    }

    const rows: OverlayUnit[] = [];
    const soils: Array<SoilProfileDto | null> = [];
    for (const u of units) {
      const [soil, wx] = await Promise.all([this.soilOf(u.id, region), this.weatherOf(u.id)]);
      const basalFromRows = totals.filter(t => t.unitId === u.id && isBasal(t.fertilizerType)).reduce((s, t) => s + Number(t.quintals ?? 0), 0);
      const npsb = basalFromRows || qtl(u.id, 'NPSB', 'NPS_B', 'NPS', 'DAP', 'NPK_ZN');
      const urea = totals.filter(t => t.unitId === u.id && isUrea(t.fertilizerType)).reduce((s, t) => s + Number(t.quintals ?? 0), 0) || qtl(u.id, 'UREA');
      const nonAggregateSum = totals.filter(t => t.unitId === u.id && t.fertilizerType !== ALL_TYPES).reduce((s, t) => s + Number(t.quintals ?? 0), 0);
      const demandQtl = qtl(u.id, ALL_TYPES) || round(nonAggregateSum, 2);
      const ha = areas.get(u.id) ?? 0;
      const need = (kgHa?: number) => (soil && kgHa !== undefined ? round((kgHa * ha) / 100, 2) : null);
      const needNpsb = need(soil?.recommendedRatesKgHa.NPSB);
      const needUrea = need(soil?.recommendedRatesKgHa.UREA);
      const soilNeedQtl = needNpsb !== null && needUrea !== null ? round(needNpsb + needUrea, 2) : null;
      const diff = soilNeedQtl ? round(((demandQtl - soilNeedQtl) / soilNeedQtl) * 100, 1) : null;

      // Decision Scorecard: Application Intensity
      const kgPerHa = ha ? round((demandQtl * 100) / ha, 1) : null;
      const intensityStatus = intensityStatusOf(kgPerHa);

      // Decision Scorecard: Nutrient Balance (Urea vs Basal NPSB/DAP)
      const { ratio: ureaToBasalRatio, balance: nutrientBalance } = nutrientBalanceOf(urea, npsb);

      // Decision Scorecard: Historical Growth Spike vs Prior Season
      const prevQtl = prevTotalsMap.get(u.id);
      const growthPct = prevQtl !== undefined && prevQtl > 0 ? round(((demandQtl - prevQtl) / prevQtl) * 100, 1) : null;

      // Decision Scorecard: Risk Flags
      const riskFlags: string[] = [];
      if (diff !== null && Math.abs(diff) > RULES.anomalyThresholdPct) {
        riskFlags.push('SOIL_MISMATCH');
      }
      if (intensityStatus === 'EXCESSIVE') {
        riskFlags.push('EXCESSIVE_INTENSITY');
      } else if (intensityStatus === 'DEFICIENT') {
        riskFlags.push('DEFICIENT_INTENSITY');
      }
      if (growthPct !== null && growthPct > 30) {
        riskFlags.push('DEMAND_SPIKE');
      } else if (growthPct !== null && growthPct < -30) {
        riskFlags.push('DEMAND_DROP');
      }
      if (nutrientBalance === 'HIGH_UREA') {
        riskFlags.push('HIGH_UREA_BIAS');
      } else if (nutrientBalance === 'HIGH_BASAL') {
        riskFlags.push('HIGH_BASAL_BIAS');
      }
      if (wx?.droughtRisk === 'HIGH' && demandQtl > 0) {
        riskFlags.push('DROUGHT_RISK');
      }

      // Decision Scorecard: Actionable Status for Regional Expert
      const decisionStatus = decisionStatusOf(intensityStatus, growthPct, riskFlags);

      rows.push({
        unitId: u.id, name: u.name, parentId: u.parentId, demandQtl: round(demandQtl, 2), farmAreaHa: round(ha, 2),
        demandKgPerHa: kgPerHa,
        soilNeedQtl, soilNeedKgPerHa: soil ? soil.recommendedRatesKgHa.NPSB + soil.recommendedRatesKgHa.UREA : null,
        differencePct: diff, flagged: diff !== null && Math.abs(diff) > RULES.anomalyThresholdPct,
        suggestion: diff === null ? null : suggestionOf(diff),
        basis: diff === null
          ? 'No soil data available for this unit'
          : `Recommended NPSB ${soil!.recommendedRatesKgHa.NPSB} + urea ${soil!.recommendedRatesKgHa.UREA} kg/ha on ${round(ha, 1)} ha; P deficiency ${soil!.deficiencies.P}%, acidic area ${soil!.acidity.acidicAreaPct}%`,
        confidence: soil ? confidenceOf(soil.soilCores) : null,
        hotspot: false,
        layerValue: layer === 'DEMAND_VS_SOIL' ? diff : soil ? LAYER_VALUE[layer](soil, wx) : null,
        droughtRisk: wx?.droughtRisk ?? null,
        soilSource: soil?.source ?? null, soilUpdated: soil?.lastUpdated ?? null, dataVersion: soil?.dataVersion ?? null,
        byType: { NPSB: { demandQtl: round(npsb, 2), needQtl: needNpsb }, UREA: { demandQtl: round(urea, 2), needQtl: needUrea } },
        ureaToBasalRatio,
        nutrientBalance,
        growthPct,
        intensityStatus,
        decisionStatus,
        riskFlags
      });
      soils.push(soil);
    }

    // Hotspot: demand above the soil-based need on low-fertility soil
    rows.forEach((r, i) => {
      const soil = soils[i];
      r.hotspot = !!soil && (r.differencePct ?? 0) > 0 && lowFertility(soil);
    });

    const totalDemandQtl = rows.reduce((s, r) => s + r.demandQtl, 0);
    const totalAreaHa = rows.reduce((s, r) => s + r.farmAreaHa, 0);
    const flaggedCount = rows.filter(r => r.decisionStatus !== 'READY_TO_APPROVE').length;
    const kpiSummary = {
      totalDemandMT: round(totalDemandQtl / 10, 2),
      totalAreaHa: round(totalAreaHa, 2),
      avgIntensityKgHa: totalAreaHa > 0 ? round((totalDemandQtl * 100) / totalAreaHa, 1) : 0,
      totalUnitsCount: rows.length,
      flaggedUnitsCount: flaggedCount,
      readyUnitsCount: rows.length - flaggedCount
    };

    const stale = rows.filter(r => r.soilSource && r.soilSource !== 'NSIS_API');
    const missing = rows.filter(r => r.differencePct === null).map(r => r.unitId);
    const demandNotice = demandStage === 'ZONE_APPROVED'
      ? 'Showing demand from submitted zone packages (not yet region-approved). Approve or return zones after reviewing this analysis.'
      : null;
    return {
      region: { id: region.id, name: region.name },
      seasonId, layer, level,
      demandStage,
      kpiSummary,
      units: rows,
      ranking: [...rows].sort((a, b) => Math.abs(b.differencePct ?? 0) - Math.abs(a.differencePct ?? 0)).map(r => r.unitId),
      missingSoilUnits: missing,
      fallback: missing.length === rows.length && rows.length > 0,
      notice: [
        demandNotice,
        stale.length
          ? `Soil data served from ${stale[0].soilSource === 'NSIS_CACHE' ? 'cache' : 'simulated source'} (version ${stale[0].dataVersion}, updated ${stale[0].soilUpdated})`
          : null
      ].filter(Boolean).join(' | ') || null
    };
  }

  /** Demand per season for the region and its zones, from `demand_totals` (decision P1). */
  async trends(region: AdminUnit, type: string | undefined) {
    const rawType = (type || ALL_TYPES).toUpperCase();
    const fertilizerTypes = (rawType === 'NPSB' || rawType === 'NPS_B')
      ? ['NPSB', 'NPS_B', 'NPS']
      : rawType === 'ALL'
        ? [ALL_TYPES]
        : [rawType];
    const zones = await this.adminUnits.activeChildren(region.id);
    const ids = [region.id, ...zones.map(z => z.id)];
    // For the current season, also include ZONE_APPROVED so trends appear before region approval.
    const [seasons, totals] = await Promise.all([
      this.seasons.list(),
      this.ds.getRepository(DemandTotal).createQueryBuilder('t')
        .where('t.stage IN (:...stages) AND t.fertilizerType IN (:...fertilizerTypes) AND t.unitId IN (:...ids)',
          { stages: ['REGION_APPROVED', 'ZONE_APPROVED'], fertilizerTypes, ids })
        .getMany()
    ]);
    // Per (unitId, seasonId, fertilizerType) prefer REGION_APPROVED over ZONE_APPROVED.
    const bestTotals = new Map<string, DemandTotal>();
    for (const t of totals) {
      const key = `${t.unitId}::${t.seasonId}::${t.fertilizerType}`;
      const existing = bestTotals.get(key);
      if (!existing || (t.stage === 'REGION_APPROVED' && existing.stage !== 'REGION_APPROVED')) bestTotals.set(key, t);
    }
    const resolvedTotals = [...bestTotals.values()];
    const bySeason = [...seasons].filter(s => resolvedTotals.some(t => t.seasonId === s.id)).reverse();
    const series = (unitId: string) => bySeason.map(s => {
      const q = resolvedTotals
        .filter(t => t.seasonId === s.id && t.unitId === unitId)
        .reduce((sum, t) => sum + Number(t.quintals ?? 0), 0);
      return { seasonId: s.id, season: s.name, demandMT: round(q / 10, 2) };
    });
    return {
      region: { id: region.id, name: region.name },
      fertilizerType: rawType === 'ALL' ? ALL_TYPES : rawType,
      seasons: bySeason.map(s => ({ id: s.id, name: s.name })),
      regionSeries: series(region.id),
      zones: zones.map(z => ({ zoneId: z.id, zone: z.name, series: series(z.id) })),
      uptake: { available: false, reason: 'Uptake data arrives with the distribution phases (9-10)' },
      repayment: { available: false, reason: 'Repayment data arrives with the finance integration (Phase 10)' }
    };
  }
}
