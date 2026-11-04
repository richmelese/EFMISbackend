import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { roundTo } from '../../common/utils/decimal';
import { Errors } from '../../common/utils/errors';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import {
  AgronomicRecommendationDto,
  FertilizerRecommendationItemDto
} from './dto/recommendation-response.dto';

export const DEFAULT_FERTILIZER_RATES_QTL_HA: Record<string, number> = {
  NPS_B: 1.0,
  UREA: 1.2,
  DAP: 1.0,
  NPS: 1.0,
  NPK_ZN: 1.0
};

@Injectable()
export class RecommendationService {
  constructor(
    @InjectRepository(Farmer) private readonly farmersRepo: Repository<Farmer>,
    @InjectRepository(Farm) private readonly farmsRepo: Repository<Farm>,
    @InjectRepository(NsisSoilProfile) private readonly soilRepo: Repository<NsisSoilProfile>
  ) {}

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

  async ratesForRegion(regionId?: string | null): Promise<Record<string, number>> {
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

  async calculateForFarmer(farmerId: string): Promise<AgronomicRecommendationDto> {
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

    const rates = await this.ratesForRegion(farmer.regionId);
    const recommendations = this.calculateForSize(totalFarmSizeHa, rates);

    return {
      farmerId: farmer.id,
      totalFarmSizeHa,
      verifiedFarmSizeHa,
      activeFarmPlotsCount: farms.length,
      hasUnverifiedLand,
      regionId: farmer.regionId || 'UNKNOWN',
      rates,
      recommendations
    };
  }
}

