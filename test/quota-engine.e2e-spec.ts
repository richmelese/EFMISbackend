import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { QuotaRun } from '../src/modules/quota/entities/quota.entities';

describe('Quota Engine & Multi-Scenario Simulation (Stage A e2e - REQ-1.4-001/005)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) =>
    t.call(method, url, tok[who]);

  beforeAll(async () => {
    t = await startTestApi({ seed: true });
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);
    tok.OROMIA = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
  });

  afterAll(async () => {
    await t.close();
  });

  it('GET /api/quota/provisional computes provisional quotas with mathematical conservation and 3-month windows', async () => {
    const res = await api('get', '/quota/provisional?historical=60&soilIndex=25&arrearsPenalty=15', 'MOA').expect(200);
    const body = res.body;

    expect(body.algorithmVersion).toBe('EFMIS-QA-1.0');
    expect(body.weights).toEqual({ historical: 60, soilIndex: 25, arrearsPenalty: 15 });
    expect(body.nationalTotalMT).toBeGreaterThan(0);

    // Mathematical conservation (sum of quotas == national total)
    expect(body.validation.equalsNationalTotal).toBe(true);
    expect(body.validation.sumOfQuotasMT).toBe(body.nationalTotalMT);

    // Data completeness
    expect(body.validation.dataCompleteness).toBeDefined();
    expect(body.validation.dataCompleteness.totalRegions).toBe(body.regions.length);

    // Check regional line details (REQ-1.4-005)
    expect(body.regions.length).toBeGreaterThan(0);
    const amhara = body.regions.find((r: any) => r.regionId === 'REG-AMHARA' || r.code === 'AM');
    expect(amhara).toBeDefined();
    expect(amhara.provisionalQuotaMT).toBeGreaterThan(0);

    // Product breakdown
    expect(amhara.npsbMT).toBeGreaterThan(0);
    expect(amhara.ureaMT).toBeGreaterThan(0);
    expect(amhara.otherMT).toBeGreaterThanOrEqual(0);

    // 3-Month agronomic delivery schedule: 40% basal, 35% main, 25% late/buffer
    expect(amhara.deliveryWindows).toBeDefined();
    expect(amhara.deliveryWindows.window1MT).toBeGreaterThan(0);
    expect(amhara.deliveryWindows.window2MT).toBeGreaterThan(0);
    expect(amhara.deliveryWindows.window3MT).toBeGreaterThan(0);
    const sumWindows = amhara.deliveryWindows.window1MT + amhara.deliveryWindows.window2MT + amhara.deliveryWindows.window3MT;
    expect(sumWindows).toBe(amhara.provisionalQuotaMT);

    // Fertilizer-level window breakdown
    expect(amhara.byFertilizer).toBeDefined();
    expect(amhara.byFertilizer.NPSB.totalMT).toBe(amhara.npsbMT);
    expect(amhara.byFertilizer.UREA.totalMT).toBe(amhara.ureaMT);

    // Procurement schedule rollup
    expect(body.procurementSchedule).toBeDefined();
    expect(body.procurementSchedule.window1MT).toBeGreaterThan(0);
    expect(body.procurementSchedule.window2MT).toBeGreaterThan(0);
    expect(body.procurementSchedule.window3MT).toBeGreaterThan(0);
  });

  it('rejects weights that do not sum to 100% with 422 Unprocessable Entity', async () => {
    const res = await api('get', '/quota/provisional?historical=50&soilIndex=20&arrearsPenalty=10', 'MOA').expect(422);
    const msg = typeof res.body.message === 'string' ? res.body.message : (res.body.message?.message || JSON.stringify(res.body));
    expect(msg).toMatch(/sum to 100%/i);
  });

  it('POST /api/quota/runs/simulate performs ephemeral simulation without persisting to DB', async () => {
    const countBefore = await ds.getRepository(QuotaRun).count();

    const simPayload = {
      weights: { historical: 40, soilIndex: 40, arrearsPenalty: 20 },
      label: 'Ephemeral Simulation Meher',
      totalMT: 1000000
    };

    const res = await api('post', '/quota/runs/simulate', 'MOA').send(simPayload).expect(201);
    const body = res.body;

    expect(body.simulated).toBe(true);
    expect(body.label).toBe('Ephemeral Simulation Meher');
    expect(body.nationalTotalMT).toBe(1000000);
    expect(body.validation.equalsNationalTotal).toBe(true);
    expect(body.regions.length).toBeGreaterThan(0);

    const countAfter = await ds.getRepository(QuotaRun).count();
    expect(countAfter).toBe(countBefore); // Nothing persisted
  });

  it('POST /api/quota/runs persists a scenario and GET /api/quota/runs/compare computes regional delta matrix', async () => {
    // 1. Create Run A (Baseline weights)
    const runARes = await api('post', '/quota/runs', 'MOA')
      .send({
        weights: { historical: 70, soilIndex: 20, arrearsPenalty: 10 },
        label: 'Meher Baseline 70/20/10',
        totalMT: 2000000,
        scenario: false
      })
      .expect(201);

    const runAId = runARes.body.id;
    expect(runAId).toBeDefined();
    expect(runARes.body.status).toBe('PROVISIONAL');

    // 2. Create Run B (Soil-Priority weights)
    const runBRes = await api('post', '/quota/runs', 'MOA')
      .send({
        weights: { historical: 30, soilIndex: 50, arrearsPenalty: 20 },
        label: 'Meher Soil-Priority 30/50/20',
        totalMT: 2000000,
        scenario: true
      })
      .expect(201);

    const runBId = runBRes.body.id;
    expect(runBId).toBeDefined();
    expect(runBRes.body.status).toBe('SCENARIO');

    // 3. Compare runs side-by-side using ?runA=...&runB=...
    const compareRes = await api('get', `/quota/runs/compare?runA=${runAId}&runB=${runBId}`, 'MOA').expect(200);
    const comparison = compareRes.body;

    expect(comparison.runs).toHaveLength(2);
    expect(comparison.runs[0].id).toBe(runAId);
    expect(comparison.runs[1].id).toBe(runBId);

    expect(comparison.deltaMatrix).toBeDefined();
    expect(comparison.deltaMatrix.length).toBeGreaterThan(0);

    const firstRegion = comparison.deltaMatrix[0];
    expect(firstRegion).toHaveProperty('regionId');
    expect(firstRegion).toHaveProperty('regionName');
    expect(firstRegion).toHaveProperty('deltaMT');
    expect(firstRegion).toHaveProperty('deltaPct');
    expect(typeof firstRegion.deltaMT).toBe('number');
    expect(typeof firstRegion.deltaPct).toBe('number');

    // Also supports comma-separated ?ids=...
    const compareIdsRes = await api('get', `/quota/runs/compare?ids=${runAId},${runBId}`, 'MOA').expect(200);
    expect(compareIdsRes.body.runs).toHaveLength(2);
  });

  it('Regional user receives scoped provisional quotas for their own region', async () => {
    const res = await api('get', '/quota/provisional', 'AMHARA').expect(200);
    expect(res.body.regions).toBeDefined();
    // Regional user only sees their own region in the regional breakdown
    expect(res.body.regions).toHaveLength(1);
    expect(res.body.regions[0].regionId).toBe('REG-AMHARA');
  });
});
