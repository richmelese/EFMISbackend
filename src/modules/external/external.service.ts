import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { NsisAdapter, SoilProfileDto } from './adapters/nsis.adapter';
import { WeatherAdapter, WeatherRiskDto } from './adapters/weather.adapter';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { stamp } from '../../common/utils/helpers';

export { FAYDA_MESSAGES } from './connectors/types';

export const NSIS_LAYERS: Record<string, keyof NsisSoilProfile> = {
  N_DEFICIENCY: 'nDeficiencyPct',
  P_DEFICIENCY: 'pDeficiencyPct',
  S_DEFICIENCY: 'sDeficiencyPct',
  B_DEFICIENCY: 'bDeficiencyPct',
  ZN_DEFICIENCY: 'znDeficiencyPct',
  K_DEFICIENCY: 'kDeficiencyPct',
  SOIL_PH: 'acidicAreaPct',
  DROUGHT_RISK: 'rainfallAnomalyPct'
};

@Injectable()
export class ExternalService {
  constructor(
    private readonly config: ConfigService,
    private readonly nsis: NsisAdapter,
    private readonly weather: WeatherAdapter,
    private readonly adminUnits: AdminUnitsService,
    @InjectRepository(NsisSoilProfile) private readonly soil: Repository<NsisSoilProfile>
  ) {}

  /**
   * Resolves soil fertility profile for any administrative unit (Region, Zone, Woreda, Kebele).
   */
  async getSoilProfile(unitId: string): Promise<SoilProfileDto> {
    return this.nsis.getProfile(unitId);
  }

  /**
   * Resolves meteorological risk profile for any unit.
   */
  async getWeatherRisk(unitId: string): Promise<WeatherRiskDto> {
    return this.weather.getRisk(unitId);
  }

  /**
   * Preloads soil and climate profiles for all zones and woredas in a region.
   */
  async preloadRegion(regionId: string): Promise<{ zonesCount: number; woredasCount: number }> {
    const zones = await this.adminUnits.children(regionId);
    let woredasCount = 0;
    for (const z of zones) {
      await this.nsis.getProfile(z.id);
      await this.weather.getRisk(z.id);
      const woredas = await this.adminUnits.children(z.id);
      woredasCount += woredas.length;
      for (const w of woredas) {
        await this.nsis.getProfile(w.id);
        await this.weather.getRisk(w.id);
      }
    }
    return { zonesCount: zones.length, woredasCount };
  }

  // Backward compatibility methods
  async nsisRaw(regionId: string) {
    return this.soil.findOne({ where: { regionId } });
  }

  async nsisProfile(regionId: string) {
    const p = await this.soil.findOne({ where: { regionId } });
    if (!p) {
      const adapted = await this.nsis.getProfile(regionId);
      const risk = await this.weather.getRisk(regionId);
      return {
        regionId,
        deficiencies: adapted.deficiencies,
        acidity: { acidicAreaPct: adapted.acidity.acidicAreaPct, averagePh: adapted.acidity.averagePh },
        organicMatterPct: adapted.organicMatterPct,
        climate: {
          droughtRisk: risk.droughtRisk,
          rainfallAnomalyPct: risk.rainfallAnomalyPct,
          source: 'Ethiopian Meteorological Institute'
        },
        recommendedRatesKgHa: adapted.recommendedRatesKgHa,
        confidence: adapted.confidence,
        verifiedPct: adapted.verifiedPct,
        soilCores: adapted.soilCores,
        dataVersion: adapted.dataVersion,
        lastUpdated: adapted.lastUpdated,
        source: adapted.source
      };
    }

    return {
      regionId,
      deficiencies: {
        N: p.nDeficiencyPct,
        P: p.pDeficiencyPct,
        S: p.sDeficiencyPct,
        B: p.bDeficiencyPct,
        Zn: p.znDeficiencyPct,
        K: p.kDeficiencyPct
      },
      acidity: { acidicAreaPct: p.acidicAreaPct, averagePh: p.avgPh },
      organicMatterPct: p.organicMatterPct,
      climate: {
        droughtRisk: p.droughtRisk,
        rainfallAnomalyPct: p.rainfallAnomalyPct,
        source: 'Ethiopian Meteorological Institute'
      },
      recommendedRatesKgHa: { NPSB: p.recommendedNpsbKgHa, UREA: p.recommendedUreaKgHa },
      confidence: p.confidence,
      verifiedPct: p.verifiedPct,
      soilCores: p.soilCores,
      dataVersion: p.dataVersion,
      lastUpdated: stamp(p.updatedAt),
      source: this.config.get('integrations.nsisUrl') ? 'NSIS_API' : 'NSIS_CACHE'
    };
  }
}
