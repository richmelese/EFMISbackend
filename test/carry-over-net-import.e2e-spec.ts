import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { CarryOverStock } from '../src/modules/national/entities/carry-over.entities';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';

describe('Carry-Over Stocks & Net Import Requirement (Stage B e2e - REQ-1.3-004)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who?: string) =>
    t.call(method, url, who ? tok[who] : undefined);

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);
    tok.FTWG = await t.loginAs('FTWG');
  });

  afterAll(async () => {
    // Reset carry-over stock for UREA to original seed value
    await ds.getRepository(CarryOverStock).update(
      { type: 'UREA' },
      { stockMt: 92000, usableMt: 88200, expiredMt: 3800, qcStatus: 'PASSED (ECAE Batch #ET-25-UR-31)', updatedBy: 'seed' }
    );
    await t.close();
  });

  it('GET /api/national/net-import: returns net import requirement equal to gross demand minus usable stock', async () => {
    const res = await api('get', '/national/net-import', 'MOA').expect(200);
    const body = res.body;

    expect(body).toHaveProperty('grossNationalDemandMT');
    expect(body).toHaveProperty('usableCarryOverMT');
    expect(body).toHaveProperty('netImportRequirementMT');

    // Net import formula verification
    const expectedNet = Math.max(0, body.grossNationalDemandMT - body.usableCarryOverMT);
    expect(body.netImportRequirementMT).toBeCloseTo(expectedNet, 1);

    // Fertilizer-level disaggregation
    expect(body.byFertilizer).toHaveProperty('NPSB');
    expect(body.byFertilizer).toHaveProperty('UREA');
    expect(body.byFertilizer).toHaveProperty('OTHER');

    for (const fertKey of ['NPSB', 'UREA', 'OTHER'] as const) {
      const line = body.byFertilizer[fertKey];
      expect(line).toHaveProperty('grossMT');
      expect(line).toHaveProperty('usableCarryOverMT');
      expect(line).toHaveProperty('netImportMT');
      const expectedLineNet = Math.max(0, line.grossMT - line.usableCarryOverMT);
      expect(line.netImportMT).toBeCloseTo(expectedLineNet, 1);
    }

    // Suggested 3-month procurement schedule / phasing
    expect(body.suggestedProcurementSchedule).toHaveLength(3);
    const [w1, w2, w3] = body.suggestedProcurementSchedule;
    expect(w1.sharePct).toBe(40);
    expect(w2.sharePct).toBe(35);
    expect(w3.sharePct).toBe(25);

    const totalPhased = w1.mt + w2.mt + w3.mt;
    expect(Math.abs(totalPhased - body.netImportRequirementMT)).toBeLessThanOrEqual(3);
  });

  it('GET /api/national/carry-over: correctly excludes substandard/expired stocks from usable deductions', async () => {
    const res = await api('get', '/national/carry-over', 'MOA').expect(200);
    const body = res.body;

    expect(body.totalUsableMT).toBeGreaterThan(0);
    expect(body.totalExpiredSubstandardMT).toBeGreaterThan(0);

    // Substandard/rejected stock line (e.g. NPK+Zn)
    const rejected = body.byFertilizer.find((f: any) => f.type === 'NPK+Zn');
    expect(rejected).toBeDefined();
    expect(rejected.usableMT).toBe(0);
    expect(rejected.expiredMT).toBeGreaterThan(0);
    expect(rejected.qcStatus).toContain('REJECTED');

    // Total usable MT must equal sum of usableMT across all lines
    const sumUsable = body.byFertilizer.reduce((s: number, f: any) => s + f.usableMT, 0);
    expect(body.totalUsableMT).toBeCloseTo(sumUsable, 1);

    // Total expired MT must equal sum of expiredMT across all lines
    const sumExpired = body.byFertilizer.reduce((s: number, f: any) => s + f.expiredMT, 0);
    expect(body.totalExpiredSubstandardMT).toBeCloseTo(sumExpired, 1);
  });

  it('GET /api/national/carry-over: categorizes warehouse inventory into Central vs Regional vs Union tiers', async () => {
    const res = await api('get', '/national/carry-over', 'MOA').expect(200);
    const body = res.body;

    expect(body).toHaveProperty('warehouseTiers');
    const { central, regionalDepot, unionPc } = body.warehouseTiers;

    // Central strategic warehouses (Mojo Mega-Hub & Djibouti Port)
    expect(central.tier).toBe('CENTRAL');
    expect(central.usableMT).toBeGreaterThan(0);
    expect(central.warehouseCount).toBeGreaterThanOrEqual(1);

    // Regional depots (Nazret, Kombolcha, Bahir Dar, Hawassa, Dire Dawa)
    expect(regionalDepot.tier).toBe('REGIONAL_DEPOT');
    expect(regionalDepot.usableMT).toBeGreaterThan(0);
    expect(regionalDepot.warehouseCount).toBeGreaterThanOrEqual(1);

    // Union / PC stores (Adama Union Store)
    expect(unionPc.tier).toBe('UNION_PC');
    expect(unionPc.usableMT).toBeGreaterThan(0);
    expect(unionPc.warehouseCount).toBeGreaterThanOrEqual(1);
  });

  it('PATCH /api/national/carry-over/UREA: succeeds without justification for adjustments <= 10%', async () => {
    // Current UREA usable is 88200; adjust to 87000 (1.36% change <= 10%)
    const res = await api('patch', '/national/carry-over/UREA', 'MOA')
      .send({ usableMT: 87000 })
      .expect(200);

    const ureaLine = res.body.byFertilizer.find((f: any) => f.type === 'UREA');
    expect(ureaLine.usableMT).toBe(87000);

    // Check recalculated net import
    expect(res.body.netImport.byFertilizer.UREA.usableCarryOverMT).toBe(87000);
  });

  it('PATCH /api/national/carry-over/UREA: rejects with 422 when adjustment > 10% lacks justification', async () => {
    // Current is 87000; adjust to 70000 (19.5% change > 10%) without justification
    const res = await api('patch', '/national/carry-over/UREA', 'MOA')
      .send({ usableMT: 70000 })
      .expect(422);

    expect(res.body.error.message).toContain('Justification is required for significant carry-over adjustments (>10%)');
  });

  it('PATCH /api/national/carry-over/UREA: succeeds when adjustment > 10% includes valid justification and records audit log', async () => {
    const reason = 'Physical stock count reconciliation after warehouse moisture re-inspection';
    const res = await api('patch', '/national/carry-over/UREA', 'MOA')
      .send({
        usableMT: 70000,
        justification: reason
      })
      .expect(200);

    const ureaLine = res.body.byFertilizer.find((f: any) => f.type === 'UREA');
    expect(ureaLine.usableMT).toBe(70000);

    // Verify audit record was created with new values and justification details
    const auditRepo = ds.getRepository(AuditLog);
    const audit = await auditRepo.findOne({
      where: { action: 'CARRY_OVER_ADJUSTED', target: 'UREA' },
      order: { seq: 'DESC' }
    });

    expect(audit).toBeDefined();
    const details = typeof audit?.details === 'string' ? JSON.parse(audit.details) : audit?.details;
    const newValues = typeof audit?.newValues === 'string' ? JSON.parse(audit.newValues) : audit?.newValues;

    expect(newValues).toMatchObject({ usableMT: 70000 });
    expect(details).toMatchObject({ reason });
  });

  it('PATCH /api/national/carry-over/UREA: rejects when usableMT + expiredMT exceeds stockMT', async () => {
    // stockMT is 92000, usableMT 90000 + expiredMT 5000 = 95000 > 92000
    const res = await api('patch', '/national/carry-over/UREA', 'MOA')
      .send({
        usableMT: 90000,
        expiredMT: 5000,
        justification: 'Attempting invalid stock balance'
      })
      .expect(422);

    expect(res.body.error.message).toContain('usableMT + expiredMT cannot exceed stockMT');
  });

  it('PATCH /api/national/carry-over/UREA: enforces role boundaries (regional user receives 403)', async () => {
    await api('patch', '/national/carry-over/UREA', 'AMHARA')
      .send({ usableMT: 85000 })
      .expect(403);
  });
});
