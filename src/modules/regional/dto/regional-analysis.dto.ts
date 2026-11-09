export class RefDto {
  id: string;
  name: string;
}

export class OverlayTypeDto {
  demandQtl: number;
  needQtl: number | null;
}

export class OverlayUnitDto {
  unitId: string;
  name: string;
  parentId: string | null;
  /** Approved demand (quintals) */
  demandQtl: number;
  /** Registered area of the farmers whose demand the region approved */
  farmAreaHa: number;
  demandKgPerHa: number | null;
  /** Recommended NPSB + urea rates x farm area; null when NSIS has no data for the unit */
  soilNeedQtl: number | null;
  soilNeedKgPerHa: number | null;
  /** (demand - need) / need, in % */
  differencePct: number | null;
  /** Beyond ±30 % */
  flagged: boolean;
  suggestion: 'INCREASE' | 'DECREASE' | 'MAINTAIN' | null;
  basis: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  /** Demand above the soil-based need on low-fertility soil */
  hotspot: boolean;
  layerValue: number | null;
  droughtRisk: string | null;
  soilSource: string | null;
  soilUpdated: string | null;
  dataVersion: string | null;
  byType: { NPSB: OverlayTypeDto; UREA: OverlayTypeDto };
  ureaToBasalRatio?: number | null;
  nutrientBalance?: 'BALANCED' | 'HIGH_UREA' | 'HIGH_BASAL' | null;
  growthPct?: number | null;
  intensityStatus?: 'NORMAL' | 'EXCESSIVE' | 'DEFICIENT' | null;
  decisionStatus?: 'READY_TO_APPROVE' | 'FLAGGED_FOR_ADJUSTMENT' | 'RETURN_FOR_VERIFICATION';
  riskFlags?: string[];
}

export class ScorecardKpiSummaryDto {
  totalDemandMT: number;
  totalAreaHa: number;
  avgIntensityKgHa: number;
  totalUnitsCount: number;
  flaggedUnitsCount: number;
  readyUnitsCount: number;
}

export class SoilOverlayDto {
  region: RefDto;
  seasonId: string;
  layer: string;
  level: 'zone' | 'woreda';
  kpiSummary?: ScorecardKpiSummaryDto;
  units: OverlayUnitDto[];
  /** Unit ids, largest absolute difference first (the table shown instead of the map) */
  ranking: string[];
  missingSoilUnits: string[];
  /** No unit has soil data: only the demand table is available */
  fallback: boolean;
  /** Set when the soil data is cached or simulated: version and date */
  notice: string | null;
}

export class TrendPointDto {
  seasonId: string;
  season: string;
  demandMT: number;
}

export class TrendZoneDto {
  zoneId: string;
  zone: string;
  series: TrendPointDto[];
}

export class NotAvailableDto {
  available: boolean;
  reason: string;
}

export class RegionalTrendsDto {
  region: RefDto;
  fertilizerType: string;
  seasons: RefDto[];
  regionSeries: TrendPointDto[];
  zones: TrendZoneDto[];
  uptake: NotAvailableDto;
  repayment: NotAvailableDto;
}

export class AlertFindingDto {
  key: string;
  severity: string;
  title: string;
}

export class EvaluateAlertsResultDto {
  regionId: string;
  seasonId: string;
  /** Conditions currently true */
  active: number;
  /** Alerts created or reopened by this run */
  raised: number;
  /** Alerts resolved because their condition cleared */
  resolved: number;
  findings: AlertFindingDto[];
}

export class InboxItemDto {
  id: string;
  regionId: string;
  regionName: string;
  seasonId: string;
  version: number;
  status: string;
  receiptNo: string;
  grossDemandMT: number;
  receivedAt: string | null;
  /** Acknowledgement deadline (24 h after receipt) */
  ackDueAt: string | null;
  acknowledgedAt: string | null;
}
