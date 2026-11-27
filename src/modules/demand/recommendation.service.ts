import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { roundTo } from '../../common/utils/decimal';
import { Errors } from '../../common/utils/errors';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { NsisAdapter, SoilProfileDto } from '../external/nsis/nsis.adapter';
import { SEASONAL_DATA_VERSION, WeatherAdapter, WeatherRiskDto } from '../external/weather/weather.adapter';
import {
  AgronomicRecommendationDto,
  FertilizerRecommendationItemDto,
  SeasonTimelineDto
} from './dto/recommendation-response.dto';
import { SeasonsService } from '../seasons/seasons.service';
import { AgronomyService } from '../agronomy/agronomy.service';
import type { Crop } from '../agronomy/entities/crop.entity';
import { seasonTimeline, SeasonTimeline, timelineAdvisories, timingFor } from './season-timeline';

export interface RecommendationBasis {
  crop: string | null;
  previousCrops: string[];
  irrigated: boolean;
  season: string | null;
  soilSource: string | null;
  soilVersion: string | null;
  weatherSource: string | null;
  droughtRisk: string | null;
  outlook: string | null;
  calculatedAt: string;
}

/** The urea rate never drops below this because of last season's crop. */
export const MIN_UREA_AFTER_CREDIT_QTL = 0.2;

export const DEFAULT_FERTILIZER_RATES_QTL_HA: Record<string, number> = {
  NPS_B: 1.0,
  UREA: 1.2,
  DAP: 1.0,
  NPS: 1.0,
  NPK_ZN: 1.0
};

export interface CropBaseline {
  npsbRateQtl: number;
  ureaRateQtl: number;
  maxUreaQtl: number;
  isLegume?: boolean;
}

export const CROP_BASELINES: Record<string, CropBaseline> = {
  TEFF: { npsbRateQtl: 1.0, ureaRateQtl: 0.8, maxUreaQtl: 0.9 }, // avoid lodging
  WHEAT: { npsbRateQtl: 1.0, ureaRateQtl: 1.0, maxUreaQtl: 1.4 },
  MAIZE: { npsbRateQtl: 1.2, ureaRateQtl: 1.5, maxUreaQtl: 2.0 }, // heavy nitrogen feeder
  BARLEY: { npsbRateQtl: 1.0, ureaRateQtl: 0.8, maxUreaQtl: 1.2 },
  SORGHUM: { npsbRateQtl: 0.8, ureaRateQtl: 0.8, maxUreaQtl: 1.2 },
  'FABA BEAN': { npsbRateQtl: 1.0, ureaRateQtl: 0.2, maxUreaQtl: 0.4, isLegume: true },
  CHICKPEA: { npsbRateQtl: 1.0, ureaRateQtl: 0.2, maxUreaQtl: 0.3, isLegume: true },
  LENTIL: { npsbRateQtl: 1.0, ureaRateQtl: 0.2, maxUreaQtl: 0.3, isLegume: true }
};

/**
 * The registration form offers crop names that are not baseline keys ("Pulses / Chickpeas"). Names are matched
 * case-insensitively; pulses use the legume baseline so they are not given cereal-level urea.
 */
const CROP_ALIASES: Record<string, string> = {
  'PULSES / CHICKPEAS': 'CHICKPEA',
  PULSES: 'CHICKPEA',
  CHICKPEAS: 'CHICKPEA',
  'CHICK PEA': 'CHICKPEA',
  LENTILS: 'LENTIL',
  FABA: 'FABA BEAN',
  'FABA BEANS': 'FABA BEAN',
  'BROAD BEAN': 'FABA BEAN'
};

export function resolveCropKey(cropName?: string | null): { key: string; baseline: CropBaseline | null } {
  const raw = (cropName || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const key = CROP_ALIASES[raw] ?? raw;
  return { key, baseline: CROP_BASELINES[key] ?? null };
}

@Injectable()
export class RecommendationService {
  constructor(
    @InjectRepository(Farmer) private readonly farmersRepo: Repository<Farmer>,
    @InjectRepository(Farm) private readonly farmsRepo: Repository<Farm>,
    @InjectRepository(NsisSoilProfile) private readonly soilRepo: Repository<NsisSoilProfile>,
    @Optional() private readonly nsisAdapter?: NsisAdapter,
    @Optional() private readonly weatherAdapter?: WeatherAdapter,
    @Optional() private readonly seasons?: SeasonsService,
    @Optional() private readonly agronomy?: AgronomyService
  ) {}

  /** The season a recommendation is for: the one asked for (id or name), else the current one. */
  async timelineFor(seasonRef?: string | null, today: Date = new Date()): Promise<SeasonTimeline | null> {
    if (!this.seasons) return null;
    try {
      const season = seasonRef ? ((await this.seasons.byName(seasonRef)) ?? (await this.seasons.byId(seasonRef))) : await this.seasons.current();
      return season ? seasonTimeline(season, today) : null;
    } catch {
      return null; // unknown season: fall back to a recommendation without timing
    }
  }

  /**
   * Resolves baseline fertilizer rates per hectare, preserving backward compatibility
   * with legacy regional soil profile tests.
   */
  resolveRates(regionId?: string | null, soilProfile?: NsisSoilProfile | null): Record<string, number> {
    const rates: Record<string, number> = { ...DEFAULT_FERTILIZER_RATES_QTL_HA };

    if (soilProfile) {
      if (typeof soilProfile.recommendedNpsbKgHa === 'number' && soilProfile.recommendedNpsbKgHa > 0) {
        rates.NPS_B = roundTo(soilProfile.recommendedNpsbKgHa / 100, 2);
      }
      if (typeof soilProfile.recommendedUreaKgHa === 'number' && soilProfile.recommendedUreaKgHa > 0) {
        rates.UREA = roundTo(soilProfile.recommendedUreaKgHa / 100, 2);
      }
    }

    return rates;
  }

  /**
   * Tailors application rates based on Soil profile, Target Crop, and Seasonal Meteorological Risk.
   */
  /** Crops and active fertilizer codes the admin has set up (null when the agronomy module is not available). */
  private async agronomyContext(): Promise<{ crops?: Crop[]; fertilizers?: string[] }> {
    if (!this.agronomy) return {};
    try {
      const [crops, fertilizers] = await Promise.all([this.agronomy.activeCrops(), this.agronomy.activeFertilizers()]);
      return { crops, fertilizers: fertilizers.map(f => f.code) };
    } catch {
      return {};
    }
  }

  /** The crop's rates from the admin list, else the built-in baselines. */
  private resolveCrop(cropName: string | null | undefined, crops?: Crop[]): { key: string; baseline: CropBaseline | null; row: Crop | null } {
    const builtIn = resolveCropKey(cropName);
    if (crops) {
      const wanted = (cropName || '').toUpperCase().replace(/\s+/g, ' ').trim();
      const row = crops.find(c => c.name.toUpperCase() === wanted || c.name.toUpperCase() === builtIn.key) ?? null;
      if (row) {
        const hasRates = row.rates.NPSB !== undefined || row.rates.UREA !== undefined;
        return {
          key: row.name.toUpperCase(),
          row,
          baseline: hasRates
            ? { npsbRateQtl: row.rates.NPSB ?? 1.0, ureaRateQtl: row.rates.UREA ?? 1.2, maxUreaQtl: row.maxRates.UREA ?? 1.8, isLegume: row.isLegume }
            : null
        };
      }
    }
    return { ...builtIn, row: null };
  }

  tailorRates(
    soil: SoilProfileDto | null,
    cropName?: string | null,
    weather?: WeatherRiskDto | null,
    context?: { timeline?: SeasonTimeline | null; irrigated?: boolean; crops?: Crop[]; fertilizers?: string[]; previousCrops?: string[] }
  ): { rates: Record<string, number>; advisories: string[] } {
    const { key: cropKey, baseline, row: cropRow } = this.resolveCrop(cropName, context?.crops);
    const cropBase = baseline || {
      npsbRateQtl: soil?.recommendedRatesKgHa ? roundTo(soil.recommendedRatesKgHa.NPSB / 100, 2) : 1.0,
      ureaRateQtl: soil?.recommendedRatesKgHa ? roundTo(soil.recommendedRatesKgHa.UREA / 100, 2) : 1.2,
      maxUreaQtl: 1.8
    };

    let npsb = cropBase.npsbRateQtl;
    let urea = cropBase.ureaRateQtl;
    const advisories: string[] = [];

    // 1. Soil nutrient adjustments
    if (soil) {
      if (soil.deficiencies.P >= 70) {
        npsb = roundTo(npsb * 1.15, 2);
        advisories.push(`High soil phosphorus deficiency (${soil.deficiencies.P}%): prioritized NPSB blend.`);
      }
      if (soil.acidity.averagePh < 5.5) {
        advisories.push(`Acidic soil detected (pH ${soil.acidity.averagePh}): advise agricultural lime application.`);
      }
      if (!cropBase.isLegume && soil.deficiencies.N >= 75) {
        urea = roundTo(Math.min(cropBase.maxUreaQtl, urea * 1.15), 2);
      }
    }

    // 1b. Last season's crop: some leave nitrogen behind, so the next crop needs less urea (percent set per crop by an admin)
    const previous = (context?.previousCrops ?? []).map(name => this.resolveCrop(name, context?.crops).row).filter((r): r is Crop => !!r);
    const credit = Math.max(0, ...previous.map(r => r.nitrogenCreditPct || 0));
    if (credit > 0 && !cropBase.isLegume) {
      urea = roundTo(Math.max(Math.min(urea, MIN_UREA_AFTER_CREDIT_QTL), urea * (1 - credit / 100)), 2);
      const from = previous.find(r => (r.nitrogenCreditPct || 0) === credit)!.name;
      advisories.push(`Last season's ${from}: Urea reduced by ${credit}% for the nitrogen it leaves in the soil.`);
    }

    // 2. Crop-specific advisory
    if (!baseline && cropKey) {
      advisories.push(`No crop-specific rates for ${cropName?.trim()}: quantities follow the soil profile defaults.`);
    }
    if (cropKey === 'TEFF') {
      advisories.push('Teff crop: Urea capped to prevent lodging (stem falling) during Meher rains.');
    } else if (cropBase.isLegume) {
      advisories.push('Legume crop (nitrogen-fixing): minimal starter Urea recommended.');
    }

    // 3. Season timeline: where today is in the season (apply-by dates)
    advisories.push(...timelineAdvisories(context?.timeline ?? null));

    // 4. Meteorological seasonal risk adjustments (REQ-1.5-002). Water on irrigated land does not depend on rain.
    let factor = 1;
    const irrigated = Boolean(context?.irrigated) || context?.timeline?.type === 'IRRIGATION';
    if (irrigated) {
      if (weather) advisories.push('Irrigated season/land: rainfall and drought risk are not used to adjust the rates.');
    } else if (weather) {
      if (weather.droughtRisk === 'SEVERE') {
        factor = 0.7;
        npsb = roundTo(npsb * 0.7, 2);
        urea = roundTo(urea * 0.7, 2);
        advisories.push('Severe drought alert: chemical fertilizer rate reduced by 30% to prevent root burn.');
      } else if (weather.droughtRisk === 'HIGH') {
        factor = 0.85;
        npsb = roundTo(npsb * 0.85, 2);
        urea = roundTo(urea * 0.85, 2);
        advisories.push('High drought risk: fertilizer dosage scaled by -15%; split top-dressing upon rainfall.');
      } else if (weather.rainfallAnomalyPct > 20) {
        advisories.push('Heavy rainfall forecast: apply Urea in split doses to minimize leaching.');
      }
    }

    const rates: Record<string, number> = {
      NPS_B: npsb,
      UREA: urea,
      DAP: npsb,
      NPS: npsb,
      NPK_ZN: npsb
    };

    // Fertilizer types the admin added: the crop's own rate when set, else 1.0 q/ha, with the same weather scaling.
    for (const code of context?.fertilizers ?? []) {
      if (code === 'NPSB' || code === 'NPS_B' || code === 'UREA') continue;
      const own = cropRow?.rates[code];
      if (own !== undefined) rates[code] = roundTo(own * factor, 2);
      else if (rates[code] === undefined) rates[code] = roundTo(1.0 * factor, 2);
    }

    return { rates, advisories };
  }

  async ratesForRegion(regionId?: string | null): Promise<Record<string, number>> {
    if (regionId && this.nsisAdapter) {
      try {
        const profile = await this.nsisAdapter.getProfile(regionId);
        return {
          NPS_B: roundTo(profile.recommendedRatesKgHa.NPSB / 100, 2),
          UREA: roundTo(profile.recommendedRatesKgHa.UREA / 100, 2),
          DAP: roundTo(profile.recommendedRatesKgHa.NPSB / 100, 2),
          NPS: roundTo(profile.recommendedRatesKgHa.NPSB / 100, 2),
          NPK_ZN: roundTo(profile.recommendedRatesKgHa.NPSB / 100, 2)
        };
      } catch {
        // Fall through to repository
      }
    }
    const soilProfile = regionId ? await this.soilRepo.findOne({ where: { regionId } }) : null;
    return this.resolveRates(regionId, soilProfile);
  }

  recommendedQtl(rates: Record<string, number>, fertilizerType: string, farmSizeHa: number): number {
    const key = fertilizerType === 'NPSB' ? 'NPS_B' : fertilizerType;
    return roundTo(Math.max(0, farmSizeHa) * (rates[key] ?? DEFAULT_FERTILIZER_RATES_QTL_HA[key] ?? 1), 2);
  }

  calculateForSize(farmSizeHa: number, rates: Record<string, number>): FertilizerRecommendationItemDto[] {
    const normalizedSize = Math.max(0, farmSizeHa);
    return Object.entries(rates).map(([fertilizerType, ratePerHaQtl]) => ({
      fertilizerType,
      ratePerHaQtl,
      recommendedQtl: roundTo(normalizedSize * ratePerHaQtl, 2)
    }));
  }

  /**
   * Preview recommendation for registration wizard (farm size, crop, and location)
   * synthesizing soil and seasonal weather data.
   */
  async previewRecommendation(
    farmSizeHa: number,
    kebeleId?: string | null,
    crop?: string | null,
    coords?: { lat: number; lon: number },
    seasonRef?: string | null,
    previousCrops?: string[],
    opts?: { irrigated?: boolean; waitMs?: number }
  ): Promise<{
    farmSizeHa: number;
    regionId: string | null;
    crop?: string;
    droughtRisk?: string;
    season?: SeasonTimelineDto;
    advisories?: string[];
    recommendedQtl: Record<string, number>;
    timing?: Record<string, string>;
    /** True while the season outlook is still being fetched: ask again in a few seconds for the final numbers */
    provisional: boolean;
    /** What the numbers were calculated from, to be stored with a saved request */
    basis: RecommendationBasis;
  }> {
    const ha = Math.max(0, farmSizeHa);
    const unitId = kebeleId || 'REG-OROMIA';

    let soil: SoilProfileDto | null = null;
    let weather: WeatherRiskDto | null = null;

    if (this.nsisAdapter) {
      try {
        soil = coords
          ? await this.nsisAdapter.getProfileByCoords(coords.lat, coords.lon, unitId)
          : await this.nsisAdapter.getProfile(unitId);
      } catch {
        soil = null;
      }
    }

    const timeline = await this.timelineFor(seasonRef);
    if (this.weatherAdapter) {
      try {
        weather = coords
          ? timeline
            ? await this.weatherAdapter.getSeasonRiskByCoords(coords.lat, coords.lon, { name: timeline.seasonName, startsOn: timeline.startsOn, endsOn: timeline.endsOn }, unitId, opts?.waitMs)
            : await this.weatherAdapter.getRiskByCoords(coords.lat, coords.lon, unitId)
          : await this.weatherAdapter.getRisk(unitId);
      } catch {
        weather = null;
      }
    }

    const { rates, advisories } = this.tailorRates(soil, crop, weather, { timeline, previousCrops, irrigated: opts?.irrigated, ...(await this.agronomyContext()) });
    if (weather?.dataVersion === SEASONAL_DATA_VERSION) advisories.push(`Season rainfall outlook: ${weather.seasonalForecast}.`);

    return {
      provisional: !!weather?.provisional,
      basis: this.basisOf(soil, weather, crop, previousCrops, timeline, !!opts?.irrigated),
      farmSizeHa: ha,
      regionId: soil?.unitId || (kebeleId ? kebeleId : null),
      crop: crop || undefined,
      droughtRisk: weather?.droughtRisk,
      season: timeline ?? undefined,
      timing: timeline ? Object.fromEntries(Object.keys(rates).map(t => [t === 'NPS_B' ? 'NPSB' : t, timingFor(timeline, t)!])) : undefined,
      advisories: advisories.length ? advisories : undefined,
      recommendedQtl: Object.fromEntries(
        Object.keys(rates).map(t => [t === 'NPS_B' ? 'NPSB' : t, this.recommendedQtl(rates, t, ha)])
      )
    };
  }

  /** What a recommendation was calculated from; stored with a saved request so the same number can be explained later. */
  basisOf(soil: SoilProfileDto | null, weather: WeatherRiskDto | null, crop: string | null | undefined, previousCrops: string[] | undefined, timeline: SeasonTimeline | null, irrigated: boolean): RecommendationBasis {
    return {
      crop: crop || null,
      previousCrops: previousCrops ?? [],
      irrigated,
      season: timeline?.seasonName ?? null,
      soilSource: soil?.source ?? null,
      soilVersion: soil?.dataVersion ?? null,
      weatherSource: weather?.dataVersion ?? null,
      droughtRisk: weather?.droughtRisk ?? null,
      outlook: weather?.seasonalForecast ?? null,
      calculatedAt: new Date().toISOString()
    };
  }

  async calculateForFarmer(farmerId: string, options?: { crop?: string; seasonId?: string; waitMs?: number }): Promise<AgronomicRecommendationDto> {
    const farmer = await this.farmersRepo.findOne({
      where: { id: farmerId, deleted: false }
    });
    if (!farmer) throw Errors.notFound('Farmer');

    const farms = await this.farmsRepo.find({
      where: { farmerId: farmer.id, active: true }
    });

    const totalFarmSizeHa = roundTo(
      farms.reduce((sum, f) => sum + (Number(f.sizeHa) || 0), 0),
      2
    );

    const verifiedFarms = farms.filter(f => f.landCertStatus === 'VERIFIED');
    const verifiedFarmSizeHa = roundTo(
      verifiedFarms.reduce((sum, f) => sum + (Number(f.sizeHa) || 0), 0),
      2
    );

    const hasUnverifiedLand = farms.some(f => f.landCertStatus !== 'VERIFIED');

    // Detect GPS coordinates from farmer's active plots
    // Farms store gpsLat / gpsLng (numeric columns can come back as strings)
    const hasGps = (f: Farm) =>
      f.gpsLat != null && f.gpsLng != null && Number.isFinite(Number(f.gpsLat)) && Number.isFinite(Number(f.gpsLng)) && !(Number(f.gpsLat) === 0 && Number(f.gpsLng) === 0);
    const plotWithGps = farms.find(hasGps);
    const lat = plotWithGps ? Number(plotWithGps.gpsLat) : null;
    const lng = plotWithGps ? Number(plotWithGps.gpsLng) : null;
    const fallbackUnit = farmer.kebeleId || farmer.woredaId || farmer.regionId || 'REG-OROMIA';

    let soil: SoilProfileDto | null = null;
    let weather: WeatherRiskDto | null = null;

    if (this.nsisAdapter) {
      try {
        soil = lat && lng
          ? await this.nsisAdapter.getProfileByCoords(lat, lng, fallbackUnit)
          : await this.nsisAdapter.getProfile(fallbackUnit);
      } catch {
        soil = null;
      }
    }

    const timeline = await this.timelineFor(options?.seasonId);
    if (this.weatherAdapter) {
      try {
        weather = lat && lng
          ? timeline
            ? await this.weatherAdapter.getSeasonRiskByCoords(lat, lng, { name: timeline.seasonName, startsOn: timeline.startsOn, endsOn: timeline.endsOn }, fallbackUnit, options?.waitMs)
            : await this.weatherAdapter.getRiskByCoords(lat, lng, fallbackUnit)
          : await this.weatherAdapter.getRisk(fallbackUnit);
      } catch {
        weather = null;
      }
    }

    // Resolve target crop: from explicit options, or farmer's primary plot crops, or legacy targetCrop
    // Last season's crops are the previous crops, never this season's target.
    const targetCrop = options?.crop || (farmer as any).targetCrop || undefined;
    const previousCrops = [...new Set(farms.flatMap(f => f.crops || []))];

    let rates: Record<string, number>;
    let advisories: string[] = [];

    const irrigated = farms.some(f => f.irrigation);

    if (soil || weather || targetCrop || timeline || previousCrops.length) {
      const tailored = this.tailorRates(soil, targetCrop, weather, { timeline, irrigated, previousCrops, ...(await this.agronomyContext()) });
      rates = tailored.rates;
      advisories = tailored.advisories;
      if (weather?.dataVersion === SEASONAL_DATA_VERSION) advisories.push(`Season rainfall outlook: ${weather.seasonalForecast}.`);
    } else {
      rates = await this.ratesForRegion(farmer.regionId);
    }

    const recommendations = this.calculateForSize(totalFarmSizeHa, rates).map(r => ({
      ...r,
      timing: timingFor(timeline, r.fertilizerType)
    }));

    return {
      farmerId: farmer.id,
      totalFarmSizeHa,
      verifiedFarmSizeHa,
      activeFarmPlotsCount: farms.length,
      hasUnverifiedLand,
      regionId: farmer.regionId || 'UNKNOWN',
      crop: targetCrop,
      droughtRisk: weather?.droughtRisk,
      rainfallAnomalyPct: weather?.rainfallAnomalyPct,
      soilSource: soil?.source,
      basis: this.basisOf(soil, weather, targetCrop, previousCrops, timeline, irrigated) as unknown as Record<string, unknown>,
      season: timeline ?? undefined,
      advisories: advisories.length ? advisories : undefined,
      rates,
      recommendations
    };
  }
}


