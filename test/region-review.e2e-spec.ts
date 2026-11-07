import { DataSource } from 'typeorm';
import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { TotalsService } from '../src/modules/aggregation/totals.service';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
const K1 = packageId(SEASON, 'KEB-01', 1);
const K2 = packageId(SEASON, 'KEB-02', 1);
const W1 = packageId(SEASON, 'WOR-OR-ADAMA', 1);
const Z1 = packageId(SEASON, 'ZONE-OR-ESHEWA', 1);
const Z2 = packageId(SEASON, 'ZONE-OR-ESHEWA', 2);
const R1 = packageId(SEASON, 'REG-OROMIA', 1);

describe('Region review: zone package review (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post', url: string, who: string) => t.call(method, url, tok[who]);
  const pkg = async (id: string, who = 'OROMIA_HEAD') => {
    const r = await api('get', `/reviews/packages/${id}`, who);
    expect(r.status).toBe(200);
    return r.body;
  };
  const decide = (id: string, who: string, body: object) => api('post', `/reviews/packages/${id}/decision`, who).send(body);
  const adjust = (id: string, who: string, body: object) => api('post', `/reviews/packages/${id}/adjustments`, who).send(body);
  const child = (p: any, id: string) => p.childPackages.find((c: any) => c.packageId === id);
  const caseOf = async (id: string) =>
    (await ds.query(`SELECT definition, status, assignee_unit_id FROM workflow_cases WHERE entity_type = 'DEMAND_PACKAGE' AND entity_id = $1`, [id]))[0];

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);

    for (const [k, email] of Object.entries({
      WONJI: SEED_USERS.WONJI_KEBELE,
      ADMIN: SEED_USERS.ADMIN,
      ADAMA: SEED_USERS.ADAMA_WOREDA,
      ZONE: SEED_USERS.EAST_SHEWA_ZONE,
      OROMIA_HEAD: SEED_USERS.OROMIA_REGION,
      OROMIA_EXPERT: SEED_USERS.OROMIA_EXPERT,
      AMHARA_HEAD: SEED_USERS.AMHARA_REGION
    })) {
      tok[k] = await t.loginAsUser(email);
    }

    // 1. Create a second farmer in Wonji (KEB-02) so we have multiple packages
    const r = await api('post', '/farmers', 'ADMIN').send({
      firstName: 'Dungugi',
      lastName: 'Farmer',
      phone: '0911223355',
      landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-5)}-2026`,
      farmSizeHa: 2,
      landTenure: 'Owner',
      reqNpsb: 2,
      reqUrea: 2.4,
      consent: true,
      kebeleId: 'KEB-02'
    });
    expect(r.status).toBe(201);
    const rev = await api('post', `/reviews/kebele/submissions/${submissionId(SEASON, r.body.id)}/review`, 'ADMIN').send({
      action: 'APPROVE',
      pin: DEMO_PIN
    });
    expect(rev.status).toBe(200);

    // 2. Submit KEB-01 and KEB-02 packages
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}`, 'WONJI')).body.id).toBe(K1);
    expect((await api('post', `/reviews/packages/${K1}/submit`, 'WONJI').send({ pin: DEMO_PIN })).status).toBe(200);
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}&unitId=KEB-02`, 'ADMIN')).body.id).toBe(K2);
    expect((await api('post', `/reviews/packages/${K2}/submit`, 'ADMIN').send({ pin: DEMO_PIN })).status).toBe(200);

    // 3. Woreda approves both kebele packages (stored in W1), then submits W1 to Zone as a whole
    const wApprove = await decide(W1, 'ADAMA', { action: 'APPROVE', pin: DEMO_PIN });
    expect(wApprove.status).toBe(200);
    expect(wApprove.body).toMatchObject({ forwarded: false, package: { status: 'OPEN' } });
    expect((await api('post', `/reviews/packages/${W1}/submit`, 'ADAMA').send({ pin: DEMO_PIN })).body).toMatchObject({ status: 'SUBMITTED' });

    // 4. Zone approves woreda package, then submits Z1 to Region
    const zApprove = await decide(Z1, 'ZONE', { action: 'APPROVE', pin: DEMO_PIN });
    expect(zApprove.status).toBe(200);
    expect(zApprove.body).toMatchObject({ forwarded: false, package: { status: 'OPEN' } });
    expect((await api('post', `/reviews/packages/${Z1}/submit`, 'ZONE').send({ pin: DEMO_PIN })).body).toMatchObject({ status: 'SUBMITTED' });
  });

  afterAll(() => t.close());

  it('submitted zone package joins the region package and region review queue', async () => {
    // Check region review queue (level=region)
    const queue = await api('get', `/reviews/packages?level=region&seasonId=${SEASON}`, 'OROMIA_EXPERT');
    expect(queue.status).toBe(200);
    expect(queue.body.map((q: any) => [q.id, q.status])).toEqual([[Z1, 'SUBMITTED']]);

    // Check region review metrics (level=region)
    const metrics = await api('get', `/reviews/packages/metrics?level=region&seasonId=${SEASON}`, 'OROMIA_HEAD');
    expect(metrics.status).toBe(200);
    expect(metrics.body.statusCounts).toMatchObject({ SUBMITTED: 1 });
    expect(metrics.body.byUnit.map((u: any) => u.unitId)).toContain('ZONE-OR-ESHEWA');

    // Check region package R1 is created with Z1 as child member
    const regPkg = await pkg(R1, 'OROMIA_HEAD');
    expect(regPkg).toMatchObject({ id: R1, unitType: 'REGION', status: 'OPEN', revision: 1 });
    expect(regPkg.childPackages.map((c: any) => [c.packageId, c.status])).toEqual([[Z1, 'SUBMITTED']]);
    expect(await caseOf(Z1)).toEqual({
      definition: 'REGION_PACKAGE_REVIEW',
      status: 'SUBMITTED',
      assignee_unit_id: 'REG-OROMIA'
    });
  });

  it('scope enforcement: reviewer from Amhara or invalid level cannot view or decide Oromia package', async () => {
    // Amhara bureau head cannot view Oromia's region package or zone package
    expect((await api('get', `/reviews/packages/${R1}`, 'AMHARA_HEAD')).status).toBe(403);
    expect((await api('get', `/reviews/packages/${Z1}`, 'AMHARA_HEAD')).status).toBe(403);

    // Amhara cannot decide on R1
    expect((await decide(R1, 'AMHARA_HEAD', { action: 'APPROVE', pin: DEMO_PIN })).status).toBe(403);

    // Woreda cannot review at region level (returns empty list due to scopeCondition)
    const woredaQueue = await api('get', `/reviews/packages?level=region&seasonId=${SEASON}`, 'ADAMA');
    expect(woredaQueue.body).toEqual([]);
  });

  it('region cannot HOLD or DISPUTE a zone package (only APPROVE or RETURN)', async () => {
    expect((await decide(R1, 'OROMIA_HEAD', { action: 'HOLD', comments: 'Try hold' })).status).toBe(400);
    expect((await decide(R1, 'OROMIA_HEAD', { action: 'DISPUTE', comments: 'Try dispute' })).status).toBe(400);
  });

  it('regional adjustment with justification is versioned and audited', async () => {
    const regPkgBefore = await pkg(R1, 'OROMIA_EXPERT');
    const childZ = child(regPkgBefore, Z1);
    const urea = childZ.lines.UREA;

    // Adjust Urea for East Shewa zone
    const adj = await adjust(R1, 'OROMIA_EXPERT', {
      memberPackageId: Z1,
      fertilizerType: 'UREA',
      newQtl: Math.round((urea + 5) * 100) / 100,
      justification: 'Regional agronomist: expected higher rainfall in East Shewa'
    });
    expect(adj.status).toBe(201);

    const regPkgAfter = await pkg(R1, 'OROMIA_EXPERT');
    const childZAfter = child(regPkgAfter, Z1);
    expect(childZAfter.lines.UREA).toBe(Math.round((urea + 5) * 100) / 100);
    expect(childZAfter.adjustmentPct).not.toBe(0);

    // Check audit trail
    const auditRes = await t.call('get', `/audit?action=PACKAGE_ADJUSTED&target=${Z1}`, tok.ADMIN);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.items.length).toBeGreaterThanOrEqual(1);
  });

  it('returning a zone package reopens its woreda packages in the zone next revision', async () => {
    // Return requires comment
    expect((await decide(R1, 'OROMIA_HEAD', { action: 'RETURN' })).status).toBe(400);

    const returned = await decide(R1, 'OROMIA_HEAD', {
      action: 'RETURN',
      comments: 'Please verify the moisture index and re-evaluate Urea quota'
    });
    expect(returned.status).toBe(200);
    expect(returned.body.package.status).toBe('OPEN');
    expect(child(returned.body.package, Z1).status).toBe('RETURNED');

    // Zone next revision Z2 is opened, holding woreda packages from Z1
    const z2 = await pkg(Z2, 'ZONE');
    expect(z2).toMatchObject({ status: 'OPEN', revision: 2 });
    expect(z2.childPackages.map((c: any) => [c.packageId, c.status])).toEqual([[W1, 'SUBMITTED']]);
    expect((await pkg(Z1, 'ZONE')).childPackages.every((c: any) => c.released)).toBe(true);
    expect((await pkg(W1, 'ADAMA')).parentPackageId).toBe(Z2);

    // Resubmit zone revision 2 after approving in zone
    const z2Approve = await decide(Z2, 'ZONE', { action: 'APPROVE', pin: DEMO_PIN });
    expect(z2Approve.status).toBe(200);
    expect(z2Approve.body).toMatchObject({ forwarded: false });
    expect((await api('post', `/reviews/packages/${Z2}/submit`, 'ZONE').send({ pin: DEMO_PIN })).status).toBe(200);

    // Region package now has Z2 as SUBMITTED and Z1 as RETURNED (superseded)
    const regPkgResubmitted = await pkg(R1, 'OROMIA_HEAD');
    expect(regPkgResubmitted.childPackages.map((c: any) => [c.packageId, c.status, c.supersededByRevision])).toEqual([
      [Z1, 'RETURNED', 2],
      [Z2, 'SUBMITTED', null]
    ]);
  });

  it('regional expert approves the zone package (region:review): lines aggregate into the region package, not auto-forwarded', async () => {
    // The expert reviews and approves zone packages; only the final submission needs the Bureau Head (REQ-1.2-007)
    const approval = await decide(R1, 'OROMIA_EXPERT', { action: 'APPROVE', pin: DEMO_PIN });
    expect(approval.status).toBe(200);
    // Region package is NOT forwarded automatically (forwardIfComplete returns false)
    expect(approval.body).toMatchObject({ forwarded: false });

    // Zone package Z2 is now APPROVED
    const z2 = await pkg(Z2, 'ZONE');
    expect(z2.status).toBe('APPROVED');

    // Region package R1 remains OPEN, with total lines aggregated
    const regPkg = await pkg(R1, 'OROMIA_HEAD');
    expect(regPkg.status).toBe('OPEN');
    expect(regPkg.lines.length).toBeGreaterThan(0);
    expect(regPkg.totalFinalQtl).toBeGreaterThan(0);
  });

  it('farmer demand status updated to Region Approved and demand_totals reflects REGION_APPROVED stage', async () => {
    // 1. Verify farmers have approvalLevel = 'Region Approved'
    const farmersRes = await api('get', `/farmers?kebeleId=KEB-01`, 'WONJI');
    expect(farmersRes.status).toBe(200);
    const wonjiFarmers = farmersRes.body.items ?? farmersRes.body;
    expect(wonjiFarmers.length).toBeGreaterThan(0);
    expect(wonjiFarmers.every((f: any) => f.approvalLevel === 'Region Approved')).toBe(true);

    // 2. Verify demand_submissions table status
    const submissions = await ds.query(
      `SELECT DISTINCT status FROM demand_submissions WHERE season_id = $1 AND admin_unit_id IN ('KEB-01', 'KEB-02')`,
      [SEASON]
    );
    expect(submissions.map((s: any) => s.status)).toEqual(['KEBELE_APPROVED']);

    // 3. Verify demand_totals has stage 'REGION_APPROVED'
    const totals = await ds.query(
      `SELECT stage, fertilizer_type, quintals FROM demand_totals WHERE season_id = $1 AND unit_id = 'REG-OROMIA' AND stage = 'REGION_APPROVED'`,
      [SEASON]
    );
    expect(totals.length).toBeGreaterThan(0);
    const regionApprovedQtl = totals.reduce((sum: number, t: any) => sum + Number(t.quintals), 0);
    expect(regionApprovedQtl).toBeGreaterThan(0);

    // 4. Nightly rebuild check: TotalsService rebuild matches delta
    const totalsService = t.app.get(TotalsService);
    const check = await totalsService.rebuild(SEASON);
    expect(check.differenceCount).toBe(0);
    expect(check.differences).toEqual([]);
  });
});
