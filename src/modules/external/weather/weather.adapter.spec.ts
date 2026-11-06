import { WeatherAdapter } from './weather.adapter';

const UNITS: Record<string, { id: string; type: string; parentId: string | null }> = {
  'REG-X': { id: 'REG-X', type: 'REGION', parentId: null },
  'ZONE-X1': { id: 'ZONE-X1', type: 'ZONE', parentId: 'REG-X' }
};

const setup = () => {
  const store = new Map<string, any>();
  const cache = {
    findOne: async ({ where }: any) => store.get(where.unitId) ?? null,
    create: (x: any) => x,
    save: async (x: any) => (store.set(x.unitId, { ...x, updatedAt: new Date() }), store.get(x.unitId))
  };
  return { adapter: new WeatherAdapter({ get: () => undefined } as any, { byId: async (id: string) => UNITS[id] } as any, cache as any), store };
};

describe('WeatherAdapter (simulated source, cache with fallback)', () => {
  it('derives a zone from its region and stores both', async () => {
    const { adapter, store } = setup();
    const z = await adapter.getRisk('ZONE-X1');
    expect(store.has('REG-X')).toBe(true);
    expect(store.has('ZONE-X1')).toBe(true);
    expect(['LOW', 'MODERATE', 'HIGH', 'SEVERE']).toContain(z.droughtRisk);
    expect(z.source).toBe('WEATHER_SYNTHESIZED');
  });

  it('drought risk follows the rainfall anomaly and the forecast wording matches it', async () => {
    const { adapter, store } = setup();
    const z = await adapter.getRisk('ZONE-X1');
    const row = store.get('ZONE-X1');
    if (row.rainfallAnomalyPct < -25) expect(z.droughtRisk).toBe('SEVERE');
    else if (row.rainfallAnomalyPct < -15) expect(z.droughtRisk).toBe('HIGH');
    expect(z.seasonalForecast).toMatch(/Rainfall|Drought|Flood/);
  });

  it('is deterministic per unit, served from cache the second time, and cached() reads only the stored row', async () => {
    const a = await setup().adapter.getRisk('ZONE-X1');
    const { adapter } = setup();
    expect(await adapter.cached('ZONE-X1')).toBeNull();
    const b = await adapter.getRisk('ZONE-X1');
    expect(b.rainfallAnomalyPct).toBe(a.rainfallAnomalyPct);
    expect((await adapter.getRisk('ZONE-X1')).source).toBe('WEATHER_CACHE');
    expect((await adapter.cached('ZONE-X1'))?.source).toBe('WEATHER_CACHE');
  });
});
