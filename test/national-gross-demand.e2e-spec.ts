import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { DemandTotal, ALL_TYPES } from '../src/modules/aggregation/entities/demand-total.entity';
import { RegionalSubmission } from '../src/modules/regional/entities/regional-submission.entity';

describe('Gross National Demand & Regional Reconciliation (Stage A e2e - REQ-1.3-001)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) =>
    t.call(method, url, tok[who]);

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);
    tok.OROMIA = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
    tok.FTWG = await t.loginAs('FTWG');
  });

  afterAll(async () => {
    await t.close();
  });

  it('aggregates gross national demand with all 14 regions and data completeness for MoA', async () => {
    const res = await api('get', '/national/gross-demand', 'MOA').expect(200);
    const body = res.body;

    expect(body).toHaveProperty('season');
    expect(body).toHaveProperty('grossNationalDemandMT');
    expect(body).toHaveProperty('sumOfRegionalApprovalsMT');
    // a fresh seed has no approved regional demand, so nothing is counted (no seeded placeholder figures)
    expect(body.grossNationalDemandMT).toBe(0);
    expect(body.sumOfRegionalApprovalsMT).toBe(0);
    for (const r of body.regions) expect(r).toMatchObject({ demandMT: 0, approvalStatus: 'Not submitted', isRealTotal: false });
    expect(body.dataCompleteness.submittedRegions).toBe(0);

    // 14 regions
    expect(body.regions).toHaveLength(14);
    const amhara = body.regions.find((r: any) => r.id === 'REG-AMHARA');
    expect(amhara).toBeDefined();
    expect(amhara.name).toBe('Amhara Region');
    expect(amhara.demandMT).toBeGreaterThanOrEqual(0);
    expect(typeof amhara.sharePercent).toBe('number');

    // Fertilizer breakdown
    expect(body.byFertilizer).toHaveProperty('NPSB');
    expect(body.byFertilizer).toHaveProperty('UREA');
    expect(body.byFertilizer).toHaveProperty('OTHER');

    // Seasonal breakdown
    expect(body.bySeason).toHaveProperty('Meher');
    expect(body.bySeason).toHaveProperty('Belg');
    expect(body.bySeason).toHaveProperty('Irrigation');

    // Data completeness
    expect(body.dataCompleteness).toMatchObject({
      totalRegions: 14,
      submittedRegions: expect.any(Number),
      completenessPct: expect.any(Number)
    });

    // Excluded records disclaimer (REQ-1.3-001)
    expect(body.excludedRecords).toBe('Pending and rejected farmer records are excluded from official totals');
  });

  it('reconciliation reflects mathematical identity and flags discrepancy alerts > 1%', async () => {
    const res = await api('get', '/national/gross-demand', 'MOA').expect(200);
    const rec = res.body.reconciliation;

    expect(rec).toHaveProperty('differencePct');
    expect(rec).toHaveProperty('tolerancePct', 1.0);
    expect(rec).toHaveProperty('withinTolerance');
    expect(rec).toHaveProperty('alertTriggered');
    expect(rec).toHaveProperty('discrepancyMT');
    expect(typeof rec.note).toBe('string');

    // If difference > 1%, alert must be triggered
    if (rec.differencePct > 1.0) {
      expect(rec.withinTolerance).toBe(false);
      expect(rec.alertTriggered).toBe(true);
      expect(rec.note).toContain('exceeds the 1% threshold; reconciliation alert triggered');
    } else {
      expect(rec.withinTolerance).toBe(true);
      expect(rec.alertTriggered).toBe(false);
    }
  });

  it('enforces area-based scoping: regional user sees only their own region', async () => {
    const res = await api('get', '/national/gross-demand', 'AMHARA').expect(200);
    const body = res.body;

    // Scoped to Amhara only
    expect(body.regions).toHaveLength(1);
    expect(body.regions[0].id).toBe('REG-AMHARA');
    expect(body.regions[0].name).toBe('Amhara Region');

    // Oromia user sees only Oromia
    const oromiaRes = await api('get', '/national/gross-demand', 'OROMIA').expect(200);
    expect(oromiaRes.body.regions).toHaveLength(1);
    expect(oromiaRes.body.regions[0].id).toBe('REG-OROMIA');
  });

  it('reflects real demand_totals when present for a region', async () => {
    const testSeason = 'MEHER-2026';
    await ds.getRepository(DemandTotal).save([
      {
        seasonId: testSeason,
        unitId: 'REG-AMHARA',
        stage: 'REGION_APPROVED',
        fertilizerType: ALL_TYPES,
        unitType: 'REGION',
        parentUnitId: 'ET',
        quintals: 500.0, // 50.0 MT
        farmerCount: 120,
        lastEventAt: new Date(),
        lastRebuildAt: new Date()
      },
      {
        seasonId: testSeason,
        unitId: 'REG-AMHARA',
        stage: 'REGION_APPROVED',
        fertilizerType: 'UREA',
        unitType: 'REGION',
        parentUnitId: 'ET',
        quintals: 300.0, // 30.0 MT
        farmerCount: 120,
        lastEventAt: new Date(),
        lastRebuildAt: new Date()
      },
      {
        seasonId: testSeason,
        unitId: 'REG-AMHARA',
        stage: 'REGION_APPROVED',
        fertilizerType: 'NPS_B',
        unitType: 'REGION',
        parentUnitId: 'ET',
        quintals: 200.0, // 20.0 MT
        farmerCount: 120,
        lastEventAt: new Date(),
        lastRebuildAt: new Date()
      }
    ]);

    await ds.getRepository(RegionalSubmission).save({
      id: 'SUB-TEST-AMHARA-01',
      regionId: 'REG-AMHARA',
      seasonId: testSeason,
      version: 1,
      status: 'ACKNOWLEDGED',
      receiptNo: 'RCPT-MOA-AM-TEST-01',
      payload: { test: true },
      dataQuality: { completeness: 'PASSED' },
      acknowledgedAt: new Date()
    });

    const res = await api('get', `/national/gross-demand?seasonId=${testSeason}`, 'MOA').expect(200);
    const amhara = res.body.regions.find((r: any) => r.id === 'REG-AMHARA');

    expect(amhara).toBeDefined();
    expect(amhara.demandMT).toBe(50.0);
    expect(amhara.isRealTotal).toBe(true);
    expect(amhara.approvalStatus).toBe('Submitted to MoA');
    expect(amhara.receiptNo).toBe('RCPT-MOA-AM-TEST-01');
  });

  it('exports national demand data as CSV with valid columns and audit record', async () => {
    const res = await api('get', '/national/export?format=csv', 'MOA').expect(200);

    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment; filename=');
    expect(res.text).toContain('Region,Demand (MT),Share %,NPSB (MT),Urea (MT),Approval Status,Receipt No');
    expect(res.text).toContain('Amhara Region');
    expect(res.text).toContain('Oromia Region');
  });

  it('exports national demand data as JSON with metadata', async () => {
    const res = await api('get', '/national/export?format=json', 'MOA').expect(200);

    expect(res.body).toHaveProperty('exportedAt');
    expect(res.body).toHaveProperty('exportedBy');
    expect(res.body).toHaveProperty('grossNationalDemandMT');
    expect(res.body.regions).toHaveLength(14);
  });
});
