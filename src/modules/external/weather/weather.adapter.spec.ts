import { COORD_CACHE_TTL_MS, WeatherAdapter } from './weather.adapter';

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
  describe('live forecast for a coordinate', () => {
    const realFetch = globalThis.fetch;
    const forecast = (mmPerDay: number) => jest.fn(async () => ({ ok: true, json: async () => ({ daily: { precipitation_sum: Array(7).fill(mmPerDay) } }) })) as unknown as typeof fetch;
    afterEach(() => { globalThis.fetch = realFetch; });

    it('keeps the unit drought risk when the coming week is dry (a dry week is not a drought season)', async () => {
      globalThis.fetch = forecast(0); // 0 mm: -100% against the weekly baseline
      const { adapter } = setup();
      const unit = await adapter.getRisk('ZONE-X1');
      const live = await adapter.getRiskByCoords(12.6, 37.4, 'ZONE-X1');
      expect(live.source).toBe('WEATHER_API');
      expect(live.rainfallAnomalyPct).toBe(-100);
      expect(live.droughtRisk).toBe(unit.droughtRisk);
      expect(live.droughtRisk).not.toBe('SEVERE');
    });

    it('serves a stored forecast only for a few hours, then asks the source again', async () => {
      const { adapter, store } = setup();
      globalThis.fetch = forecast(30);
      await adapter.getRiskByCoords(12.6, 37.4, 'ZONE-X1');
      const fetchMock = forecast(60);
      globalThis.fetch = fetchMock;
      expect((await adapter.getRiskByCoords(12.6, 37.4, 'ZONE-X1')).source).toBe('WEATHER_CACHE');
      expect(fetchMock).not.toHaveBeenCalled();

      const row = store.get('WEATHER_12.6000_37.4000');
      row.fetchedAt = new Date(Date.now() - COORD_CACHE_TTL_MS - 1000);
      const fresh = await adapter.getRiskByCoords(12.6, 37.4, 'ZONE-X1');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fresh.source).toBe('WEATHER_API');
      expect(fresh.rainfallAnomalyPct).toBe(1300); // 7 x 60 mm = 420 mm against the 30 mm weekly baseline
    });
  });
});
