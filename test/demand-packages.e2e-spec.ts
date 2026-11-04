// Phase 5 Stage A: kebele demand packages. The kebele's KEBELE_APPROVED requests leave as one signed package per
// season (pending, partially approved, returned and rejected requests stay out); approvals after the submission land in
// the next revision; open packages are submitted automatically once the collection deadline has passed.
import { DataSource } from 'typeorm';
import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import { DemandPackagesService } from '../src/modules/reviews/packages/demand-packages.service';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
/** Seeded Wonji (KEB-01) request, approved by the kebele */
const SEEDED_APPROVED = 'SUB-2026-04821';
const R1 = packageId(SEASON, 'KEB-01', 1);
const R2 = packageId(SEASON, 'KEB-01', 2);

describe('Demand packages: kebele submission (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let packages: DemandPackagesService;
  const tok: Record<string, string> = {};
  /** Wonji requests registered by the DA in beforeAll, by the decision each gets */
  const sub: Record<'approved' | 'pending' | 'partial' | 'returned' | 'rejected' | 'late', string> = {} as any;

  const api = (method: 'get' | 'post', url: string, who: string) => t.call(method, url, tok[who]);
  const current = (who = 'WONJI', q = '') => api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}${q}`, who);
  const review = (id: string, body: object) => api('post', `/reviews/kebele/submissions/${id}/review`, 'WONJI').send(body);
  const audits = async (action: string, target: string) => {
    const rows = await ds.query(`SELECT details, user_name, unit_id FROM audit_log WHERE action = $1 AND target = $2 ORDER BY seq`, [action, target]);
    return rows.map((r: any) => ({ details: r.details ? JSON.parse(r.details) : null, userName: r.user_name, unitId: r.unit_id }));
  };

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    packages = t.app.get(DemandPackagesService);
    for (const [k, email] of Object.entries({
      DA: SEED_USERS.DA_WONJI, WONJI: SEED_USERS.WONJI_KEBELE, KOKA: SEED_USERS.KOKA_KEBELE, ADAMA: SEED_USERS.ADAMA_WOREDA
    })) tok[k] = await t.loginAsUser(email);

    const stamp = Date.now().toString().slice(-5);
    for (const [i, k] of (['approved', 'pending', 'partial', 'returned', 'rejected', 'late'] as const).entries()) {
      // 1 ha at the recommended rates (NPS_B 1.0, Urea 1.2 qtl/ha): an ordinary request, no quality flag
      const r = await api('post', '/farmers', 'DA').send({
        firstName: 'Package', lastName: `${k} ${stamp}`, phone: '0911223344', landCertNumber: `NRLAIS-OR-AD-${stamp}${i}-2026`,
        farmSizeHa: 1, landTenure: 'Owner', reqNpsb: 1, reqUrea: 1.2, consent: true
      });
      expect(r.status).toBe(201);
      sub[k] = submissionId(SEASON, r.body.id);
    }
    expect((await review(sub.approved, { action: 'APPROVE', pin: DEMO_PIN })).status).toBe(200);
    expect((await review(sub.partial, {
      action: 'PARTIAL_APPROVE', pin: DEMO_PIN, comments: 'Urea above the woreda ceiling',
      lines: [{ fertilizerType: 'NPS_B', decision: 'APPROVE' }, { fertilizerType: 'UREA', decision: 'REVISION' }]
    })).status).toBe(200);
    expect((await review(sub.returned, { action: 'REQUEST_REVISION', comments: 'Check the farm size' })).status).toBe(200);
    expect((await review(sub.rejected, { action: 'REJECT', comments: 'Not a farmer of this kebele' })).status).toBe(200);
  });

  afterAll(() => t.close());

  it('the first approval of the season opens the kebele package (revision 1)', async () => {
    const [pkg] = await ds.query(`SELECT revision, status FROM demand_packages WHERE id = $1`, [R1]);
    expect(pkg).toEqual({ revision: 1, status: 'OPEN' });
  });

  it('the open package holds exactly the KEBELE_APPROVED requests, with their approved quintals', async () => {
    const r = await current();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: R1, status: 'OPEN', unitType: 'KEBELE', adminUnitId: 'KEB-01', unitName: 'Wonji Gefersa', seasonId: SEASON });
    expect(r.body.members.map((x: any) => x.submissionId).sort()).toEqual([SEEDED_APPROVED, sub.approved].sort());
    const mine = r.body.members.find((x: any) => x.submissionId === sub.approved);
    expect(mine.lines).toEqual({ NPS_B: 1, UREA: 1.2 });
    expect(mine.approvedQtl).toBe(2.2);
    // lines and total are the sums of the members
    const sum = (type: string) => r.body.members.reduce((s: number, x: any) => s + (x.lines[type] ?? 0), 0);
    for (const l of r.body.lines) expect(l.approvedQtl).toBeCloseTo(sum(l.fertilizerType), 2);
    expect(r.body.totalApprovedQtl).toBeCloseTo(r.body.members.reduce((s: number, x: any) => s + x.approvedQtl, 0), 2);
    expect(r.body.memberCount).toBe(2);
    expect(r.body.revisions).toEqual([expect.objectContaining({ id: R1, status: 'OPEN', memberCount: 2 })]);
  });

  it('the woreda officer sees the kebele package; a kebele that is not a kebele is refused', async () => {
    expect((await current('ADAMA', '&unitId=KEB-01')).body.id).toBe(R1);
    expect((await current('ADAMA', '&unitId=WOR-OR-ADAMA')).status).toBe(400);
  });

  it('submission needs the officer PIN', async () => {
    expect((await api('post', `/reviews/packages/${R1}/submit`, 'WONJI').send({})).status).toBe(400); // a PIN or the account password is required
    expect((await api('post', `/reviews/packages/${R1}/submit`, 'WONJI').send({ pin: '0000' })).status).toBe(401);
    expect((await ds.query(`SELECT status FROM demand_packages WHERE id = $1`, [R1]))[0].status).toBe('OPEN');
  });

  it('submission snapshots the members, signs, opens the woreda review case and notifies the woreda officer', async () => {
    const r = await api('post', `/reviews/packages/${R1}/submit`, 'WONJI').send({ pin: DEMO_PIN });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: R1, status: 'SUBMITTED', autoSubmitted: false, memberCount: 2 });
    expect(r.body.signatureId).toMatch(/^SIG-/);
    expect(r.body.members.map((x: any) => x.submissionId).sort()).toEqual([SEEDED_APPROVED, sub.approved].sort());

    const stored = await ds.query(`SELECT submission_id FROM demand_package_members WHERE package_id = $1 ORDER BY 1`, [R1]);
    expect(stored.map((x: any) => x.submission_id)).toEqual([SEEDED_APPROVED, sub.approved].sort());
    const [wfc] = await ds.query(`SELECT definition, entity_type, status, assignee_unit_id, season_id FROM workflow_cases WHERE id = $1`, [r.body.workflowCaseId]);
    expect(wfc).toEqual({ definition: 'DEMAND_PACKAGE_REVIEW', entity_type: 'DEMAND_PACKAGE', status: 'SUBMITTED', assignee_unit_id: 'WOR-OR-ADAMA', season_id: SEASON });
    const [audit] = await audits('PACKAGE_SUBMITTED', R1);
    expect(audit).toMatchObject({
      unitId: 'KEB-01', details: { revision: 1, memberCount: 2, signatureId: r.body.signatureId, workflowCaseId: r.body.workflowCaseId }
    });
    const notes = await ds.query(
      `SELECT title FROM notifications WHERE recipient_role = 'WOREDA' AND recipient_unit_id = 'WOR-OR-ADAMA' AND channel = 'IN_APP' AND title LIKE 'Wonji Gefersa%'`
    );
    expect(notes).toHaveLength(1);
  });

  it('a submitted package cannot be submitted again', async () => {
    const r = await api('post', `/reviews/packages/${R1}/submit`, 'WONJI').send({ pin: DEMO_PIN });
    expect(r.status).toBe(409);
  });

  it('without new approvals the kebele screen shows the submitted revision', async () => {
    const r = await current();
    expect(r.body).toMatchObject({ id: R1, status: 'SUBMITTED' });
  });

  it('an approval after submission lands in revision 2, not in the submitted package', async () => {
    expect((await review(sub.late, { action: 'APPROVE', pin: DEMO_PIN })).status).toBe(200);
    const r = await current();
    expect(r.body).toMatchObject({ id: R2, revision: 2, status: 'OPEN', memberCount: 1 });
    expect(r.body.members.map((x: any) => x.submissionId)).toEqual([sub.late]);
    expect(r.body.revisions.map((x: any) => [x.id, x.status])).toEqual([[R1, 'SUBMITTED'], [R2, 'OPEN']]);
    expect((await ds.query(`SELECT count(*)::int AS n FROM demand_package_members WHERE package_id = $1`, [R1]))[0].n).toBe(2);
  });

  it('nothing is submitted automatically on the collection deadline day itself', async () => {
    const { collectionDeadline } = (await current()).body;
    const summary = await packages.autoSubmitDue(new Date(`${collectionDeadline}T23:00:00`));
    expect(summary.packageIds).not.toContain(R2);
    expect((await current()).body.status).toBe('OPEN');
  });

  it('after the deadline the open package is submitted by the system, unsigned', async () => {
    const { collectionDeadline } = (await current()).body;
    const after = new Date(`${collectionDeadline}T12:00:00`);
    after.setDate(after.getDate() + 1);
    const summary = await packages.autoSubmitDue(after);
    expect(summary.packageIds).toContain(R2);

    const r = await current();
    expect(r.body).toMatchObject({ id: R2, status: 'SUBMITTED', autoSubmitted: true, submittedBy: null, signatureId: null, memberCount: 1 });
    expect(r.body.workflowCaseId).toMatch(/^WFC-/);
    const [audit] = await audits('PACKAGE_AUTO_SUBMITTED', R2);
    expect(audit).toMatchObject({ userName: 'System', unitId: 'KEB-01', details: { revision: 2, memberCount: 1, signatureId: null } });

    // nothing left to submit: a second run does nothing for this kebele
    expect((await packages.autoSubmitDue(after)).packageIds).not.toContain(R2);
  });

  it('an empty open package is left alone at the deadline', async () => {
    // Koka (KEB-04) has no approved request: an open package without members
    const open = await packages.ensureOpen('KEB-04', SEASON);
    expect(open).toMatchObject({ status: 'OPEN', revision: 1 });
    const summary = await packages.autoSubmitDue(new Date('2030-01-01T12:00:00'));
    expect(summary.packageIds).not.toContain(open!.id);
    expect((await ds.query(`SELECT status FROM demand_packages WHERE id = $1`, [open!.id]))[0].status).toBe('OPEN');
    // and the officer cannot submit it either
    const r = await api('post', `/reviews/packages/${open!.id}/submit`, 'KOKA').send({ pin: DEMO_PIN });
    expect(r.status).toBe(409);
  });

  it('a kebele with nothing approved has no package to show', async () => {
    expect((await api('get', '/reviews/packages/kebele/current?seasonId=BELG-2026', 'WONJI')).status).toBe(404);
  });
});
