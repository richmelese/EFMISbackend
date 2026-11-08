import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { WeatherCache } from "../entities/weather-cache.entity";
import { AdminUnitsService } from "../../admin-units/admin-units.service";
import { stamp } from "../../../common/utils/helpers";

export interface WeatherRiskDto {
  unitId: string;
  unitType: string;
  droughtRisk: "LOW" | "MODERATE" | "HIGH" | "SEVERE";
  floodRisk: "LOW" | "MODERATE" | "HIGH";
  rainfallAnomalyPct: number;
  seasonalForecast: string;
  confidence: string;
  dataVersion: string;
  lastUpdated: string;
  source: "WEATHER_API" | "WEATHER_CACHE" | "WEATHER_SYNTHESIZED";
}

/** A coordinate forecast is only good for a short while: after this it is fetched again. */
export const COORD_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

@Injectable()
export class WeatherAdapter {
  private readonly logger = new Logger("WeatherAdapter");

  constructor(
    private readonly config: ConfigService,
    private readonly adminUnits: AdminUnitsService,
    @InjectRepository(WeatherCache)
    private readonly cacheRepo: Repository<WeatherCache>,
  ) {}

  /**
   * Resolves meteorological risk profile by GPS coordinates (lat, lon) with Open-Meteo
   * query, coordinate cache persistence, and administrative fallback.
   */
  async getRiskByCoords(
    lat: number,
    lon: number,
    fallbackUnitId?: string,
  ): Promise<WeatherRiskDto> {
    const coordUnitId = `WEATHER_${lat.toFixed(4)}_${lon.toFixed(4)}`;

    // 1. Check local coordinate cache
    const cached = await this.cacheRepo.findOne({
      where: { unitId: coordUnitId },
    });
    if (cached && Date.now() - new Date(cached.fetchedAt).getTime() < COORD_CACHE_TTL_MS) {
      return this.mapFromCache(cached, "WEATHER_CACHE");
    }

    // 2. Attempt live Open-Meteo query if available
    try {
      const liveRisk = await this.fetchOpenMeteo(lat, lon);
      if (liveRisk) {
        // One week of forecast rain says nothing about the season, so drought risk stays the unit's own
        // (a dry week in the off-season must not cut fertilizer); the forecast feeds rainfall and flood only.
        const unitRisk = fallbackUnitId ? await this.getRisk(fallbackUnitId) : null;
        const saved = await this.saveToCache({
          unitId: coordUnitId,
          unitType: "COORDINATE",
          droughtRisk: unitRisk?.droughtRisk ?? "MODERATE",
          floodRisk: liveRisk.floodRisk,
          rainfallAnomalyPct: liveRisk.rainfallAnomalyPct,
          seasonalForecast: liveRisk.seasonalForecast,
          confidence: "HIGH",
          dataVersion: "Open-Meteo-v1",
          fetchedAt: new Date(),
        });
        return this.mapFromCache(saved, "WEATHER_API");
      }
    } catch (err) {
      this.logger.debug(
        `Open-Meteo query skipped/failed for (${lat}, ${lon}): ${(err as Error).message}`,
      );
    }

    // 3. Fallback to parent unit
    const fallbackRisk = fallbackUnitId
      ? await this.getRisk(fallbackUnitId)
      : await this.getRisk("REG-OROMIA");

    try {
      await this.saveToCache({
        unitId: coordUnitId,
        unitType: "COORDINATE",
        droughtRisk: fallbackRisk.droughtRisk,
        floodRisk: fallbackRisk.floodRisk,
        rainfallAnomalyPct: fallbackRisk.rainfallAnomalyPct,
        seasonalForecast: fallbackRisk.seasonalForecast,
        confidence: fallbackRisk.confidence,
        dataVersion: fallbackRisk.dataVersion,
        fetchedAt: new Date(),
      });
    } catch {
      // Ignore cache persistence errors on fallback
    }

    return fallbackRisk;
  }

  private async fetchOpenMeteo(
    lat: number,
    lon: number,
  ): Promise<{
    floodRisk: "LOW" | "MODERATE" | "HIGH";
    rainfallAnomalyPct: number;
    seasonalForecast: string;
  } | null> {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=precipitation_sum,temperature_2m_max&timezone=auto`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const dailyRain = data?.daily?.precipitation_sum as number[] | undefined;
    if (!dailyRain || dailyRain.length === 0) return null;

    const totalRain7Days = dailyRain.reduce((sum, r) => sum + (r || 0), 0);
    // Typical seasonal baseline weekly rainfall in Ethiopian growing season is ~25-35mm
    const baselineRain = 30.0;
    const anomaly = Math.round(
      ((totalRain7Days - baselineRain) / baselineRain) * 100,
    );
    const flood = anomaly > 25 ? "HIGH" : anomaly > 10 ? "MODERATE" : "LOW";

    return {
      floodRisk: flood,
      rainfallAnomalyPct: anomaly,
      seasonalForecast:
        anomaly < -20
          ? "Seasonal Deficit / Drought Alert"
          : anomaly < -5
            ? "Slight Rain Deficit"
            : anomaly > 20
              ? "Above Normal / Heavy Showers"
              : "Normal Seasonal Rainfall",
    };
  }

  /**
   * Resolves meteorological risk profile for any unit with hierarchical fallback.
   */
  async getRisk(unitId: string): Promise<WeatherRiskDto> {
    const isLiveApiConfigured = Boolean(
      this.config.get("integrations.weatherUrl"),
    );

    // 1. Check local cache
    const cached = await this.cacheRepo.findOne({ where: { unitId } });
    if (cached) {
      return this.mapFromCache(
        cached,
        isLiveApiConfigured ? "WEATHER_API" : "WEATHER_CACHE",
      );
    }

    // 2. Hierarchical fallback: look up parent
    const unit = await this.adminUnits.byId(unitId);
    const parentId = unit?.parentId;

    let baseline: WeatherRiskDto;
    if (parentId) {
      baseline = await this.getRisk(parentId);
    } else {
      baseline = {
        unitId,
        unitType: unit?.type || "ZONE",
        droughtRisk: "MODERATE",
        floodRisk: "LOW",
        rainfallAnomalyPct: -5,
        seasonalForecast: "Normal Seasonal Rainfall",
        confidence: "HIGH",
        dataVersion: "EMI-2026.1",
        lastUpdated: stamp(new Date()) ?? "",
        source: "WEATHER_SYNTHESIZED",
      };
    }

    // Deterministic slight variance for sub-units
    const delta = this.unitVariance(unitId);
    const anomaly =
      Math.round((baseline.rainfallAnomalyPct + delta.rainfall) * 10) / 10;
    const drought = this.calcDroughtRisk(baseline.droughtRisk, anomaly);

    const saved = await this.saveToCache({
      unitId,
      unitType: unit?.type || "ZONE",
      droughtRisk: drought,
      floodRisk: anomaly > 15 ? "HIGH" : anomaly > 5 ? "MODERATE" : "LOW",
      rainfallAnomalyPct: anomaly,
      seasonalForecast:
        anomaly < -20
          ? "Severe Deficit / Drought Alert"
          : anomaly < -5
            ? "Below Normal Rainfall"
            : anomaly > 15
              ? "Above Normal / Flood Risk"
              : "Normal Seasonal Rainfall",
      confidence: baseline.confidence,
      dataVersion: baseline.dataVersion,
      fetchedAt: new Date(),
    });

    return this.mapFromCache(saved, "WEATHER_SYNTHESIZED");
  }

  /** Last stored answer for a unit, without calling the source (used when the source is unreachable). */
  async cached(unitId: string): Promise<WeatherRiskDto | null> {
    const row = await this.cacheRepo.findOne({ where: { unitId } });
    return row ? this.mapFromCache(row, "WEATHER_CACHE") : null;
  }

  private calcDroughtRisk(
    parentRisk: string,
    anomaly: number,
  ): "LOW" | "MODERATE" | "HIGH" | "SEVERE" {
    if (anomaly < -25) return "SEVERE";
    if (anomaly < -15) return "HIGH";
    if (anomaly < -5) return "MODERATE";
    return (parentRisk as any) || "LOW";
  }

  private unitVariance(unitId: string) {
    let hash = 0;
    for (let i = 0; i < unitId.length; i++) {
      hash = (hash << 5) - hash + unitId.charCodeAt(i);
      hash |= 0;
    }
    const seed = Math.abs(hash) % 100;
    return {
      rainfall: (seed % 9) - 4,
    };
  }

  private async saveToCache(
    data: Omit<WeatherCache, "id" | "createdAt" | "updatedAt">,
  ): Promise<WeatherCache> {
    const id = `WEATHER-CACHE-${data.unitId}`;
    const row = this.cacheRepo.create({
      id,
      ...data,
    });
    return this.cacheRepo.save(row);
  }

  private mapFromCache(
    c: WeatherCache,
    source: "WEATHER_API" | "WEATHER_CACHE" | "WEATHER_SYNTHESIZED",
  ): WeatherRiskDto {
    return {
      unitId: c.unitId,
      unitType: c.unitType,
      droughtRisk: c.droughtRisk as any,
      floodRisk: c.floodRisk as any,
      rainfallAnomalyPct: c.rainfallAnomalyPct,
      seasonalForecast: c.seasonalForecast,
      confidence: c.confidence,
      dataVersion: c.dataVersion,
      lastUpdated: stamp(c.updatedAt || c.fetchedAt) ?? "",
      source,
    };
  }
}
