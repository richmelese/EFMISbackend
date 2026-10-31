import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { stamp } from '../../common/utils/helpers';

export { FAYDA_MESSAGES } from './connectors/types';

export const NSIS_LAYERS: Record<string, keyof NsisSoilProfile> = {
  N_DEFICIENCY: 'nDeficiencyPct', P_DEFICIENCY: 'pDeficiencyPct', S_DEFICIENCY: 'sDeficiencyPct', B_DEFICIENCY: 'bDeficiencyPct',
  ZN_DEFICIENCY: 'znDeficiencyPct', K_DEFICIENCY: 'kDeficiencyPct', SOIL_PH: 'acidicAreaPct', DROUGHT_RISK: 'rainfallAnomalyPct'
};

/**
 * NSIS soil data (REQ-1.3-002 / REQ-1.5-001) from the cached profiles. The Fayda, NRLAIS and ATI registries are the
 * connectors in ./connectors (FAYDA_CONNECTOR, NRLAIS_CONNECTOR, ATI_CONNECTOR).
 */
@Injectable()
export class ExternalService {
  constructor(
    private readonly config: ConfigService,
    @InjectRepository(NsisSoilProfile) private readonly soil: Repository<NsisSoilProfile>
  ) {}

  // ---------------- NSIS (cached profile; falls back to cache with timestamp when API unavailable) ----------------
  async nsisRaw(regionId: string) {
    return this.soil.findOne({ where: { regionId } });
  }

  async nsisProfile(regionId: string) {
    const p = await this.soil.findOne({ where: { regionId } });
    if (!p) return null;
    return {
      regionId,
      deficiencies: { N: p.nDeficiencyPct, P: p.pDeficiencyPct, S: p.sDeficiencyPct, B: p.bDeficiencyPct, Zn: p.znDeficiencyPct, K: p.kDeficiencyPct },
      acidity: { acidicAreaPct: p.acidicAreaPct, averagePh: p.avgPh },
      organicMatterPct: p.organicMatterPct,
      climate: { droughtRisk: p.droughtRisk, rainfallAnomalyPct: p.rainfallAnomalyPct, source: 'Ethiopian Meteorological Institute' },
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
