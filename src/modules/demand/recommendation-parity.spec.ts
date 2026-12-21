/**
 * The DA phone app works out recommendations offline with its own copy of the rules
 * (mobile/src/core/agronomy/recommendOffline.ts). This test runs the same cases through both copies:
 * when a rule changes on the server, it fails until the phone copy is changed the same way.
 */
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: null } }), { virtual: true });

import { RecommendationService } from './recommendation.service';
import { tailorRates as phoneTailorRates } from '../../../../mobile/src/core/agronomy/recommendOffline';

const server = new RecommendationService({} as any, {} as any, {} as any);

const soil = (N: number, P: number, ph: number) =>
  ({
    deficiencies: { N, P, S: 50, B: 30, Zn: 25, K: 5 },
    acidity: { averagePh: ph, acidicAreaPct: 35 },
    organicMatterPct: 2,
    recommendedRatesKgHa: { NPSB: 110, UREA: 130 }
  }) as any;

const ADMIN_CROPS = [
  { name: 'Wheat', rates: { NPSB: 1.1, UREA: 1.3 }, maxRates: { UREA: 1.6 }, isLegume: false, nitrogenCreditPct: 0 },
  { name: 'Teff', rates: { NPSB: 1.0, UREA: 0.8, NPK_ZN: 0.5 }, maxRates: { UREA: 0.9 }, isLegume: false, nitrogenCreditPct: 0 },
  { name: 'Faba Bean', rates: { NPSB: 1.0, UREA: 0.2 }, maxRates: { UREA: 0.4 }, isLegume: true, nitrogenCreditPct: 20 },
  { name: 'Sorghum', rates: {}, maxRates: {}, isLegume: false, nitrogenCreditPct: 0 }
] as any[];

const SOILS = { none: null, rich: soil(40, 50, 6.2), poor: soil(80, 85, 5.2), edge: soil(75, 70, 5.5) };
const CROPS = ['Wheat', 'Teff', 'Faba Bean', 'Sorghum', 'Maize', 'Pulses / Chickpeas', 'Coffee', ''];
const RISKS = [null, 'LOW', 'MODERATE', 'HIGH', 'SEVERE'];
const cases: Array<[string, any]> = [];
for (const [soilName, s] of Object.entries(SOILS))
  for (const crop of CROPS)
    for (const risk of RISKS)
      for (const irrigated of [false, true])
        for (const admin of [true, false])
          for (const previousCrops of [[], ['Faba Bean']])
            cases.push([
              `${soilName} soil · ${crop || 'no crop'} · risk ${risk} · ${irrigated ? 'irrigated' : 'rain-fed'} · ${admin ? 'admin crops' : 'built-in'} · after ${previousCrops.join(',') || 'nothing'}`,
              { soil: s, crop, risk, irrigated, previousCrops, crops: admin ? ADMIN_CROPS : undefined, fertilizers: admin ? ['NPSB', 'UREA', 'NPK_ZN', 'KCL'] : undefined }
            ]);

describe('Recommendation: phone (offline) and server give the same result', () => {
  it.each(cases)('%s', (_name, c) => {
    const weather = c.risk ? ({ droughtRisk: c.risk, rainfallAnomalyPct: 0 } as any) : null;
    const onServer = server.tailorRates(c.soil, c.crop, weather, {
      timeline: null,
      irrigated: c.irrigated,
      crops: c.crops,
      fertilizers: c.fertilizers,
      previousCrops: c.previousCrops
    });
    const onPhone = phoneTailorRates(
      { soil: c.soil, crop: c.crop, droughtRisk: c.risk, irrigated: c.irrigated, crops: c.crops, fertilizers: c.fertilizers, previousCrops: c.previousCrops },
      null
    );
    expect(onPhone.rates).toEqual(onServer.rates);
    expect(onPhone.advisories).toEqual(onServer.advisories);
  });
});
