import { RecommendationService, DEFAULT_FERTILIZER_RATES_QTL_HA } from './recommendation.service';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { seasonTimeline } from './season-timeline';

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

    describe('last season crop', () => {
      const crop = (name: string, urea: number, credit = 0, isLegume = false) =>
        ({ name, rates: { NPSB: 1, UREA: urea }, maxRates: { UREA: 2 }, isLegume, nitrogenCreditPct: credit }) as any;
      const crops = [crop('Wheat', 1.0), crop('Chickpea', 0.2, 25, true), crop('Teff', 0.8), crop('Lean', 0.3)];

      it('cuts urea by the credit of the previous crop and says why', () => {
        const { rates, advisories } = service.tailorRates(null, 'Wheat', null, { crops, previousCrops: ['Chickpea'] });
        expect(rates.UREA).toBe(0.75);
        expect(rates.NPS_B).toBe(1.0);
        expect(advisories.some(a => a.includes('Chickpea') && a.includes('25%'))).toBe(true);
      });

      it('changes nothing when the previous crop has no credit, or no crop is known', () => {
        expect(service.tailorRates(null, 'Wheat', null, { crops, previousCrops: ['Teff'] }).rates.UREA).toBe(1.0);
        expect(service.tailorRates(null, 'Wheat', null, { crops, previousCrops: [] }).rates.UREA).toBe(1.0);
        expect(service.tailorRates(null, 'Wheat', null, { crops, previousCrops: ['Unlisted crop'] }).rates.UREA).toBe(1.0);
      });

      it('uses the largest credit, not the sum, and never goes below the floor', () => {
        const many = [...crops, crop('Lentil', 0.2, 40, true)];
        expect(service.tailorRates(null, 'Wheat', null, { crops: many, previousCrops: ['Chickpea', 'Lentil'] }).rates.UREA).toBe(0.6);
        const heavy = [crop('Lean', 0.3), crop('Fixer', 0.2, 50, true)];
        expect(service.tailorRates(null, 'Lean', null, { crops: heavy, previousCrops: ['Fixer'] }).rates.UREA).toBe(0.2);
      });

      it('does not cut urea again for a legume that already needs little', () => {
        expect(service.tailorRates(null, 'Chickpea', null, { crops, previousCrops: ['Chickpea'] }).rates.UREA).toBe(0.2);
      });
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
  describe('crop names from the registration form', () => {
    it('treats "Pulses / Chickpeas" as a legume, not as a cereal with full urea', () => {
      const { rates, advisories } = service.tailorRates(null, 'Pulses / Chickpeas', null);
      expect(rates.UREA).toBe(0.2);
      expect(advisories.some(a => a.includes('Legume'))).toBe(true);
    });

    it('ignores case and extra spaces in a crop name', () => {
      expect(service.tailorRates(null, '  maize ', null).rates.UREA).toBe(1.5);
    });

    it('says so when a crop has no rates of its own, instead of passing the defaults off as crop advice', () => {
      const { rates, advisories } = service.tailorRates(null, 'Sugarcane', null);
      expect(rates.UREA).toBeGreaterThan(0);
      expect(advisories.some(a => a.includes('No crop-specific rates for Sugarcane'))).toBe(true);
    });
  });

  describe('farm location', () => {
    const farmer = { id: 'F1', regionId: 'REG-AMHARA', kebeleId: 'KEB-1', deleted: false } as Farmer;
    const farm = (over: Record<string, unknown>) => ({ id: 'P1', farmerId: 'F1', sizeHa: 1, active: true, landCertStatus: 'VERIFIED', crops: [], ...over }) as unknown as Farm;
    const adapters = () => {
      const soil = { deficiencies: { N: 70, P: 75, S: 50, B: 30, Zn: 25, K: 5 }, acidity: { averagePh: 5.7 }, recommendedRatesKgHa: { NPSB: 100, UREA: 100 }, source: 'NSIS_API' };
      const nsis = { getProfileByCoords: jest.fn().mockResolvedValue(soil), getProfile: jest.fn().mockResolvedValue(soil) };
      const weather = { getRiskByCoords: jest.fn().mockResolvedValue(null), getRisk: jest.fn().mockResolvedValue(null) };
      return { nsis, weather, svc: new RecommendationService(farmersRepo, farmsRepo, soilRepo, nsis as any, weather as any) };
    };

    it('looks the soil and weather up at the farm GPS (gpsLat / gpsLng, numeric columns arrive as strings)', async () => {
      const { nsis, weather, svc } = adapters();
      farmersRepo.findOne.mockResolvedValue(farmer);
      farmsRepo.find.mockResolvedValue([farm({ gpsLat: '12.6030', gpsLng: '37.4650' })]);
      await svc.calculateForFarmer('F1');
      expect(nsis.getProfileByCoords).toHaveBeenCalledWith(12.603, 37.465, 'KEB-1');
      expect(weather.getRiskByCoords).toHaveBeenCalledWith(12.603, 37.465, 'KEB-1');
      expect(nsis.getProfile).not.toHaveBeenCalled();
    });

    it('uses the unit when no farm has a location (a missing or 0,0 location is not a location)', async () => {
      const { nsis, svc } = adapters();
      farmersRepo.findOne.mockResolvedValue(farmer);
      farmsRepo.find.mockResolvedValue([farm({ gpsLat: null, gpsLng: null }), farm({ id: 'P2', gpsLat: '0', gpsLng: '0' })]);
      await svc.calculateForFarmer('F1');
      expect(nsis.getProfileByCoords).not.toHaveBeenCalled();
      expect(nsis.getProfile).toHaveBeenCalledWith('KEB-1');
    });
  });
  describe('season timeline', () => {
    const meher = { id: 'MEHER-2026', name: 'Meher 2026', type: 'MEHER', startsOn: '2026-06-01', endsOn: '2026-12-31' };
    const irrigation = { id: 'IRRIGATION-2026', name: 'Irrigation 2026-27', type: 'IRRIGATION', startsOn: '2026-11-01', endsOn: '2027-04-30' };
    const at = (season: typeof meher, iso: string) => seasonTimeline(season as any, new Date(`${iso}T09:00:00Z`));
    const severe = { droughtRisk: 'SEVERE', floodRisk: 'LOW', rainfallAnomalyPct: -30 } as any;

    it('adds the apply-by dates for where the season stands, without changing the soil-based quantities', () => {
      const plain = service.tailorRates(null, 'Wheat', null);
      const early = service.tailorRates(null, 'Wheat', null, { timeline: at(meher, '2026-06-10') });
      const late = service.tailorRates(null, 'Wheat', null, { timeline: at(meher, '2026-11-08') });
      expect(early.rates).toEqual(plain.rates);
      expect(late.rates).toEqual(plain.rates);
      expect(early.advisories.join(' ')).toMatch(/Meher 2026 day 9: NPSB \(basal\) is due at planting until 2026-07-16/);
      expect(late.advisories.join(' ')).toMatch(/Meher 2026: the fertilizer application window closed on 2026-08-20/);
    });

    it('does not cut rates for drought in the irrigation season, or on irrigated land in any season', () => {
      const rainFed = service.tailorRates(null, 'Wheat', severe);
      expect(rainFed.rates.UREA).toBe(0.7);
      const inIrrigationSeason = service.tailorRates(null, 'Wheat', severe, { timeline: at(irrigation, '2026-11-08') });
      expect(inIrrigationSeason.rates.UREA).toBe(1.0);
      expect(inIrrigationSeason.advisories.join(' ')).toMatch(/Irrigated season\/land/);
      const irrigatedFarm = service.tailorRates(null, 'Wheat', severe, { timeline: at(meher, '2026-07-01'), irrigated: true });
      expect(irrigatedFarm.rates.UREA).toBe(1.0);
    });

    describe('which season is used', () => {
      const seasons = { current: jest.fn(), byName: jest.fn(), byId: jest.fn() };
      const withSeasons = () => new RecommendationService(farmersRepo, farmsRepo, soilRepo, undefined, undefined, seasons as any);
      beforeEach(() => {
        seasons.current.mockResolvedValue(meher);
        seasons.byName.mockResolvedValue(null);
        seasons.byId.mockResolvedValue(irrigation);
      });

      it('takes the current season unless one is asked for (by name or id)', async () => {
        const today = new Date('2026-11-08T09:00:00Z');
        expect((await withSeasons().timelineFor(undefined, today))?.seasonId).toBe('MEHER-2026');
        expect((await withSeasons().timelineFor('IRRIGATION-2026', today))?.phase).toBe('BASAL_WINDOW');
        seasons.byName.mockResolvedValue(meher);
        expect((await withSeasons().timelineFor('Meher 2026', today))?.phase).toBe('WINDOW_CLOSED');
      });

      it('gives no timeline, and no failure, for an unknown season or without a seasons service', async () => {
        seasons.byId.mockRejectedValue(new Error('not found'));
        expect(await withSeasons().timelineFor('NOPE')).toBeNull();
        expect(await service.timelineFor(undefined)).toBeNull();
      });

      it('returns the season and, per product, whether its window has passed', async () => {
        jest.useFakeTimers().setSystemTime(new Date('2026-11-08T09:00:00Z'));
        try {
          farmersRepo.findOne.mockResolvedValue({ id: 'F1', regionId: 'REG-AMHARA', deleted: false } as Farmer);
          farmsRepo.find.mockResolvedValue([{ id: 'P1', farmerId: 'F1', sizeHa: 2, active: true, landCertStatus: 'VERIFIED', crops: ['Maize'], irrigation: false }] as unknown as Farm[]);
          const r = await withSeasons().calculateForFarmer('F1');
          expect(r.season).toMatchObject({ seasonId: 'MEHER-2026', phase: 'WINDOW_CLOSED', dayOfSeason: 160 });
          expect(r.recommendations.every(x => x.timing === 'WINDOW_PASSED')).toBe(true);
          const forIrrigation = await withSeasons().calculateForFarmer('F1', { seasonId: 'IRRIGATION-2026' });
          expect(forIrrigation.season?.phase).toBe('BASAL_WINDOW');
          expect(forIrrigation.recommendations.find(x => x.fertilizerType === 'NPS_B')?.timing).toBe('APPLY_AT_PLANTING');
          expect(forIrrigation.recommendations.find(x => x.fertilizerType === 'UREA')?.timing).toBe('TOP_DRESS');
        } finally {
          jest.useRealTimers();
        }
      });
    });
  });
});
