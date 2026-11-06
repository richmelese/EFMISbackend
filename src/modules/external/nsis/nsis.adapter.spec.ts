import { NsisAdapter } from './nsis.adapter';

const UNITS: Record<string, { id: string; type: string; parentId: string | null }> = {
  'REG-X': { id: 'REG-X', type: 'REGION', parentId: null },
  'ZONE-X1': { id: 'ZONE-X1', type: 'ZONE', parentId: 'REG-X' },
  'WOR-X1': { id: 'WOR-X1', type: 'WOREDA', parentId: 'ZONE-X1' }
};

const setup = (legacy: any = null, live = false) => {
  const store = new Map<string, any>();
  const cache = {
    findOne: async ({ where }: any) => store.get(where.unitId) ?? null,
    create: (x: any) => x,
    save: async (x: any) => (store.set(x.unitId, { ...x, updatedAt: new Date() }), store.get(x.unitId))
  };
  const adapter = new NsisAdapter(
    { get: () => (live ? 'https://nsis.example' : undefined) } as any,
    { byId: async (id: string) => UNITS[id] } as any,
    cache as any,
    { findOne: async () => legacy } as any
  );
  return { adapter, store };
};

describe('NsisAdapter (simulated source, cache with fallback)', () => {
  it('serves a cached answer without asking the source again, marked as cache', async () => {
    const { adapter, store } = setup();
    await adapter.getProfile('ZONE-X1');
    expect(store.has('ZONE-X1')).toBe(true);
    const again = await adapter.getProfile('ZONE-X1');
    expect(again.source).toBe('NSIS_CACHE');
  });

  it('is deterministic per unit: the same unit gets the same figures in a fresh cache', async () => {
    const a = await setup().adapter.getProfile('WOR-X1');
    const b = await setup().adapter.getProfile('WOR-X1');
    expect(a.deficiencies).toEqual(b.deficiencies);
    expect(a.recommendedRatesKgHa).toEqual(b.recommendedRatesKgHa);
  });

  it('a woreda starts from its zone, which starts from its region, with bounded variation', async () => {
    const { adapter, store } = setup();
    const w = await adapter.getProfile('WOR-X1');
    expect(['REG-X', 'ZONE-X1', 'WOR-X1'].every((id) => store.has(id))).toBe(true);
    const r = await adapter.getProfile('REG-X');
    expect(Math.abs(w.deficiencies.P - r.deficiencies.P)).toBeLessThanOrEqual(30);
    expect(w.soilCores).toBeGreaterThanOrEqual(50);
    expect(['HIGH', 'MEDIUM', 'LOW']).toContain(w.confidence);
  });

  it('seeds a region from the legacy soil profile and keeps its version', async () => {
    const legacy = {
      nDeficiencyPct: 80, pDeficiencyPct: 81, sDeficiencyPct: 50, bDeficiencyPct: 30, znDeficiencyPct: 20, kDeficiencyPct: 5, acidicAreaPct: 40, avgPh: 5.5, organicMatterPct: 2,
      recommendedNpsbKgHa: 120, recommendedUreaKgHa: 90, confidence: 'HIGH', verifiedPct: 90, soilCores: 300, dataVersion: 'NSIS-LEGACY', updatedAt: new Date()
    };
    const p = await setup(legacy).adapter.getProfile('REG-X');
    expect(p.deficiencies.P).toBe(81);
    expect(p.dataVersion).toBe('NSIS-LEGACY');
    expect(p.recommendedRatesKgHa).toEqual({ NPSB: 120, UREA: 90 });
  });

  it('cached() answers from the stored row only: null before, the row after', async () => {
    const { adapter } = setup();
    expect(await adapter.cached('ZONE-X1')).toBeNull();
    await adapter.getProfile('ZONE-X1');
    expect((await adapter.cached('ZONE-X1'))?.source).toBe('NSIS_CACHE');
  });
});
