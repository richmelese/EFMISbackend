import { RecommendationService, DEFAULT_FERTILIZER_RATES_QTL_HA } from './recommendation.service';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';

describe('RecommendationService', () => {
  let service: RecommendationService;
  let farmersRepo: any;
  let farmsRepo: any;
  let soilRepo: any;

  beforeEach(() => {
    farmersRepo = {
      findOne: jest.fn()
    };
    farmsRepo = {
      find: jest.fn()
    };
    soilRepo = {
      findOne: jest.fn()
    };
    service = new RecommendationService(farmersRepo, farmsRepo, soilRepo);
  });

  describe('resolveRates', () => {
    it('uses standard default benchmarks when no soil profile exists', () => {
      const rates = service.resolveRates('REG-UNKNOWN', null);
      expect(rates).toEqual({
        NPS_B: 1.0,
        UREA: 1.2,
        DAP: 1.0,
        NPS: 1.0,
        NPK_ZN: 1.0
      });
    });

    it('adjusts NPS_B and UREA rates based on regional NSIS soil profile (kg/ha to qtl/ha)', () => {
      const soilProfile = {
        regionId: 'REG-AMHARA',
        recommendedNpsbKgHa: 110,
        recommendedUreaKgHa: 130
      } as NsisSoilProfile;

      const rates = service.resolveRates('REG-AMHARA', soilProfile);
      expect(rates.NPS_B).toBe(1.1);
      expect(rates.UREA).toBe(1.3);
      expect(rates.DAP).toBe(1.0);
      expect(rates.NPK_ZN).toBe(1.0);
    });
  });

  describe('calculateForSize', () => {
    it('computes exact quintals for a given holding size', () => {
      const rates = {
        NPS_B: 1.0,
        UREA: 1.2,
        DAP: 1.0
      };
      const recs = service.calculateForSize(2.5, rates);
      expect(recs).toEqual([
        { fertilizerType: 'NPS_B', ratePerHaQtl: 1.0, recommendedQtl: 2.5 },
        { fertilizerType: 'UREA', ratePerHaQtl: 1.2, recommendedQtl: 3.0 },
        { fertilizerType: 'DAP', ratePerHaQtl: 1.0, recommendedQtl: 2.5 }
      ]);
    });

    it('handles 0 or negative land size gracefully', () => {
      const recs = service.calculateForSize(0, DEFAULT_FERTILIZER_RATES_QTL_HA);
      for (const r of recs) {
        expect(r.recommendedQtl).toBe(0);
      }
    });
  });

  describe('calculateForFarmer', () => {
    it('aggregates active farm holdings and detects unverified plots', async () => {
      const mockFarmer = {
        id: 'FARM-2026-00001',
        name: 'Taye Belay',
        regionId: 'REG-OROMIA',
        deleted: false
      } as Farmer;

      const mockFarms = [
        { id: 'PLOT-01', farmerId: 'FARM-2026-00001', sizeHa: 1.5, active: true, landCertStatus: 'VERIFIED' },
        { id: 'PLOT-02', farmerId: 'FARM-2026-00001', sizeHa: 1.0, active: true, landCertStatus: 'PENDING' }
      ] as Farm[];

      const mockSoil = {
        regionId: 'REG-OROMIA',
        recommendedNpsbKgHa: 100,
        recommendedUreaKgHa: 120
      } as NsisSoilProfile;

      farmersRepo.findOne.mockResolvedValue(mockFarmer);
      farmsRepo.find.mockResolvedValue(mockFarms);
      soilRepo.findOne.mockResolvedValue(mockSoil);

      const result = await service.calculateForFarmer('FARM-2026-00001');

      expect(result.farmerId).toBe('FARM-2026-00001');
      expect(result.totalFarmSizeHa).toBe(2.5);
      expect(result.verifiedFarmSizeHa).toBe(1.5);
      expect(result.activeFarmPlotsCount).toBe(2);
      expect(result.hasUnverifiedLand).toBe(true);

      const urea = result.recommendations.find(r => r.fertilizerType === 'UREA');
      expect(urea?.recommendedQtl).toBe(3.0);

      const npsb = result.recommendations.find(r => r.fertilizerType === 'NPS_B');
      expect(npsb?.recommendedQtl).toBe(2.5);
    });

    it('throws 404 when farmer is not found', async () => {
      farmersRepo.findOne.mockResolvedValue(null);
      await expect(service.calculateForFarmer('NON-EXISTENT')).rejects.toThrow();
    });
  });

  describe('ratesForRegion / recommendedQtl (shared with the farmer registry)', () => {
    it('uses the region\'s NSIS rates and accepts the registry name NPSB for NPS_B', async () => {
      soilRepo.findOne.mockResolvedValue({ regionId: 'REG-AMHARA', recommendedNpsbKgHa: 110, recommendedUreaKgHa: 130 });
      const rates = await service.ratesForRegion('REG-AMHARA');
      expect(service.recommendedQtl(rates, 'NPSB', 10)).toBe(11);
      expect(service.recommendedQtl(rates, 'NPS_B', 10)).toBe(11);
      expect(service.recommendedQtl(rates, 'UREA', 10)).toBe(13);
    });

    it('falls back to the defaults without a region or profile', async () => {
      const rates = await service.ratesForRegion(null);
      expect(soilRepo.findOne).not.toHaveBeenCalled();
      expect(service.recommendedQtl(rates, 'UREA', 2)).toBe(2.4);
      expect(service.recommendedQtl(rates, 'OTHER', 2)).toBe(2);
    });
  });

  describe('tailorRates with Crop & Weather', () => {
    it('tailors rates for Teff to prevent lodging by capping Urea', () => {
      const { rates, advisories } = service.tailorRates(null, 'Teff', null);
      expect(rates.UREA).toBe(0.8);
      expect(rates.NPS_B).toBe(1.0);
      expect(advisories.some(a => a.includes('lodging'))).toBe(true);
    });

    it('tailors rates for Legumes (Faba Bean) by drastically lowering Urea due to nitrogen-fixation', () => {
      const { rates, advisories } = service.tailorRates(null, 'Faba Bean', null);
      expect(rates.UREA).toBe(0.2);
      expect(rates.NPS_B).toBe(1.0);
      expect(advisories.some(a => a.includes('Legume'))).toBe(true);
    });

    it('scales down chemical fertilizer dosage during severe drought to prevent root burn', () => {
      const weather = {
        unitId: 'REG-OROMIA',
        unitType: 'REGION',
        droughtRisk: 'SEVERE',
        floodRisk: 'LOW',
        rainfallAnomalyPct: -30,
        seasonalForecast: 'Severe drought',
        confidence: 'HIGH',
        dataVersion: '1.0',
        lastUpdated: 'now',
        source: 'WEATHER_SYNTHESIZED'
      } as any;

      const { rates, advisories } = service.tailorRates(null, 'Wheat', weather);
      // Wheat base: NPSB 1.0, Urea 1.0 -> scaled by 0.7 = 0.7
      expect(rates.NPS_B).toBe(0.7);
      expect(rates.UREA).toBe(0.7);
      expect(advisories.some(a => a.includes('Severe drought alert'))).toBe(true);
    });
  });
});
