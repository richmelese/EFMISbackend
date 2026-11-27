import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { WeatherCache } from "../entities/weather-cache.entity";
import { AdminUnitsService } from "../../admin-units/admin-units.service";
import { stamp } from "../../../common/utils/helpers";
import { assessSeasonRainfall, remainingWindow, shiftYears, windowTotal } from "./seasonal-rainfall";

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
  /** The season outlook is still being fetched: these numbers are the unit's own risk and may change on the next request */
  provisional?: boolean;
}

/** A seasonal outlook is revised about once a month, so a week-old answer is still good. */
export const SEASON_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SEASONAL_DATA_VERSION = "Open-Meteo-Seasonal-v1";
const NORMAL_YEARS = 10;
/** How long a request waits for the seasonal lookup before carrying on without it. */
export const SEASON_WAIT_MS = 4000;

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

  private seasonalPausedUntil = 0;

  /**
   * Rainfall outlook for one season at a GPS point: the seasonal forecast (ensemble) for the dates still ahead,
   * compared with the average of the same dates over the last 10 years. Stored for a week. The seasonal service can
   * be slow, so when it has not answered in a few seconds the request carries on with the unit's own risk while the
   * lookup finishes in the background and is stored for the next request. When the services are unreachable the
   * last stored outlook (any age) is used.
   */
  async getSeasonRiskByCoords(
    lat: number,
    lon: number,
    season: { name: string; startsOn: string; endsOn: string },
    fallbackUnitId?: string,
    waitMs: number = SEASON_WAIT_MS,
  ): Promise<WeatherRiskDto> {
    const window = remainingWindow(season.startsOn, season.endsOn, new Date());
    if (!window) return this.getRiskByCoords(lat, lon, fallbackUnitId);

    const key = `S_${lat.toFixed(3)}_${lon.toFixed(3)}_${season.startsOn.replace(/-/g, "")}`;
    const cached = await this.cacheRepo.findOne({ where: { unitId: key } });
    if (cached && Date.now() - new Date(cached.fetchedAt).getTime() < SEASON_CACHE_TTL_MS) {
      return this.mapFromCache(cached, "WEATHER_CACHE");
    }

    if (Date.now() >= this.seasonalPausedUntil) {
      const lookup = (async (): Promise<WeatherRiskDto | null> => {
        try {
          const outlook = await this.fetchSeasonOutlook(lat, lon, window);
          if (!outlook) return null;
          const saved = await this.saveToCache({
            unitId: key,
            unitType: "SEASON",
            droughtRisk: outlook.droughtRisk,
            floodRisk: outlook.floodRisk,
            rainfallAnomalyPct: outlook.anomalyPct,
            seasonalForecast: `${season.name}: ${outlook.forecastMm} mm forecast vs ${outlook.normalMm} mm normal (${outlook.anomalyPct > 0 ? "+" : ""}${outlook.anomalyPct}%)`.slice(0, 100),
            confidence: "MEDIUM",
            dataVersion: SEASONAL_DATA_VERSION,
            fetchedAt: new Date(),
          });
          return this.mapFromCache(saved, "WEATHER_API");
        } catch (err) {
          this.seasonalPausedUntil = Date.now() + 60_000;
          this.logger.debug(`Seasonal outlook unavailable; paused for 60s: ${(err as Error).message}`);
          return null;
        }
      })();
      const quick = await Promise.race([lookup, new Promise<"SLOW">((resolve) => setTimeout(() => resolve("SLOW"), waitMs))]);
      if (quick && quick !== "SLOW") return quick;
      if (quick === "SLOW" && !cached) return { ...(await this.getRiskByCoords(lat, lon, fallbackUnitId)), provisional: true };
    }

    if (cached) return this.mapFromCache(cached, "WEATHER_CACHE");
    return this.getRiskByCoords(lat, lon, fallbackUnitId);
  }

  private async fetchSeasonOutlook(lat: number, lon: number, window: { from: string; to: string; days: number }) {
    const today = new Date().toISOString().slice(0, 10);
    // The seasonal forecast reaches 217 days ahead (about 190 days with values for every member).
    const horizon = new Date(Date.parse(today) + 216 * 86_400_000).toISOString().slice(0, 10);
    const asked = window.to > horizon ? horizon : window.to;
    const daysAhead = Math.round((Date.parse(asked) - Date.parse(today)) / 86_400_000) + 1;
    const tz = "Africa%2FAddis_Ababa";
    const forecastUrl = `https://seasonal-api.open-meteo.com/v1/seasonal?latitude=${lat}&longitude=${lon}&daily=precipitation_sum&forecast_days=${Math.min(217, Math.max(1, daysAhead))}&timezone=${tz}`;
    const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${shiftYears(window.from, NORMAL_YEARS)}&end_date=${shiftYears(asked, 1)}&daily=precipitation_sum&timezone=${tz}`;
    const [fRes, aRes] = await Promise.all([
      fetch(forecastUrl, { signal: AbortSignal.timeout(25_000) }),
      fetch(archiveUrl, { signal: AbortSignal.timeout(25_000) }),
    ]);
    if (!fRes.ok || !aRes.ok) return null;
    const forecast = ((await fRes.json()) as any)?.daily;
    const archive = ((await aRes.json()) as any)?.daily;
    if (!forecast?.time || !archive?.time) return null;

    // Use only the dates the forecast has values for, on both sides of the comparison.
    const series: Array<number | null> = forecast.precipitation_sum ?? [];
    let last = series.length - 1;
    while (last >= 0 && (series[last] === null || series[last] === undefined)) last--;
    if (last < 0) return null;
    const to = forecast.time[last] < asked ? (forecast.time[last] as string) : asked;
    if (to < window.from) return null;

    const memberKeys = Object.keys(forecast).filter((k) => k.startsWith("precipitation_sum_member"));
    if (memberKeys.length === 0) return null;
    const memberTotals = memberKeys
      .map((k) => windowTotal(forecast.time, forecast[k], window.from, to))
      .filter((v): v is number => v !== null);

    const normals: number[] = [];
    for (let y = 1; y <= NORMAL_YEARS; y++) {
      const total = windowTotal(archive.time, archive.precipitation_sum, shiftYears(window.from, y), shiftYears(to, y));
      if (total !== null) normals.push(total);
    }
    if (normals.length < 5) return null;
    return assessSeasonRainfall(memberTotals, normals.reduce((x, y) => x + y, 0) / normals.length);
  }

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
