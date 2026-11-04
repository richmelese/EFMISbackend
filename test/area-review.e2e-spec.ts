// Phase 5 Stage B: woreda and zone review of demand packages. Wonji (KEB-01) and Dungugi Boro (KEB-02) submit their
// kebele packages to Adama woreda; the woreda adjusts, holds, partially approves (one kebele returned), approves the
// resubmitted revision and so forwards its package to East Shewa zone; the zone returns it once (the woreda reviews
// again), disputes, resumes and approves, which submits the zone package to the region.
import { DataSource } from 'typeorm';
import { WorkflowService } from '../src/modules/workflow/workflow.service';
import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
const K1 = packageId(SEASON, 'KEB-01', 1);
const K2 = packageId(SEASON, 'KEB-02', 1);
const K2R2 = packageId(SEASON, 'KEB-02', 2);
const W1 = packageId(SEASON, 'WOR-OR-ADAMA', 1);
const W2 = packageId(SEASON, 'WOR-OR-ADAMA', 2);
const Z1 = packageId(SEASON, 'ZONE-OR-ESHEWA', 1);

describe('Area review: woreda & zone package review (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post', url: string, who: string) => t.call(method, url, tok[who]);
  const pkg = async (id: string, who = 'ADAMA') => {
    const r = await api('get', `/reviews/packages/${id}`, who);
    expect(r.status).toBe(200);
    return r.body;
  };
  const decide = (id: string, who: string, body: object) => api('post', `/reviews/packages/${id}/decision`, who).send(body);
  const adjust = (id: string, who: string, body: object) => api('post', `/reviews/packages/${id}/adjustments`, who).send(body);
  const child = (p: any, id: string) => p.childPackages.find((c: any) => c.packageId === id);
  const caseOf = async (id: string) =>
    (await ds.query(`SELECT definition, status, assignee_unit_id FROM workflow_cases WHERE entity_type = 'DEMAND_PACKAGE' AND entity_id = $1`, [id]))[0];
  const lastAudit = async (action: string, target: string) => {
    const [r] = await ds.query(`SELECT details, old_values, new_values FROM audit_log WHERE action = $1 AND target = $2 ORDER BY seq DESC LIMIT 1`, [action, target]);
    const parse = (v: string | null) => (v ? JSON.parse(v) : null);
    return r && { details: parse(r.details), old: parse(r.old_values), new: parse(r.new_values) };
  };

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    for (const [k, email] of Object.entries({
      WONJI: SEED_USERS.WONJI_KEBELE, KOKA: SEED_USERS.KOKA_KEBELE, ADMIN: SEED_USERS.ADMIN, ADAMA: SEED_USERS.ADAMA_WOREDA,
      LUME: SEED_USERS.LUME_WOREDA, ZONE: SEED_USERS.EAST_SHEWA_ZONE
    })) tok[k] = await t.loginAsUser(email);

    // Dungugi Boro (KEB-02, Adama) has no kebele officer: the administrator registers and approves a request there
    const r = await api('post', '/farmers', 'ADMIN').send({
      firstName: 'Dungugi', lastName: 'Farmer', phone: '0911223355', landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-5)}-2026`,
      farmSizeHa: 2, landTenure: 'Owner', reqNpsb: 2, reqUrea: 2.4, consent: true, kebeleId: 'KEB-02'
    });
    expect(r.status).toBe(201);
    const review = await api('post', `/reviews/kebele/submissions/${submissionId(SEASON, r.body.id)}/review`, 'ADMIN').send({ action: 'APPROVE', pin: DEMO_PIN });
    expect(review.status).toBe(200);

    // both kebeles submit to Adama woreda
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}`, 'WONJI')).body.id).toBe(K1);
    expect((await api('post', `/reviews/packages/${K1}/submit`, 'WONJI').send({ pin: DEMO_PIN })).status).toBe(200);
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}&unitId=KEB-02`, 'ADMIN')).body.id).toBe(K2);
    expect((await api('post', `/reviews/packages/${K2}/submit`, 'ADMIN').send({ pin: DEMO_PIN })).status).toBe(200);
  });

  afterAll(() => t.close());

  it('submitted kebele packages join the woreda package and its review queue', async () => {
    const w = await pkg(W1);
    expect(w).toMatchObject({ unitType: 'WOREDA', status: 'OPEN', reviewLevel: 'WOREDA', memberCount: 2 });
    expect(w.childPackages.map((c: any) => [c.packageId, c.status])).toEqual([[K1, 'SUBMITTED'], [K2, 'SUBMITTED']]);
    expect(w.availableActions).toEqual(['APPROVE', 'RETURN', 'PARTIAL_APPROVE', 'HOLD', 'ADJUST']);
    // the woreda package shows the sum of its members
    const sum = (type: string) => w.childPackages.reduce((s: number, c: any) => s + (c.lines[type] ?? 0), 0);
    for (const l of w.lines) expect(l.finalQtl).toBeCloseTo(sum(l.fertilizerType), 2);
    expect((await pkg(K1)).parentPackageId).toBe(W1);

    const queue = (await api('get', `/reviews/packages?level=woreda&seasonId=${SEASON}`, 'ADAMA')).body;
    expect(queue.filter((q: any) => q.parentPackageId === W1).map((q: any) => q.id).sort()).toEqual([K1, K2]);
    expect(queue.every((q: any) => q.status === 'SUBMITTED' && q.pendingHours >= 0)).toBe(true);
    expect((await api('get', `/reviews/packages?level=woreda&seasonId=${SEASON}`, 'LUME')).body.filter((q: any) => q.parentPackageId === W1)).toEqual([]);
    // the zone sees no woreda package before the woreda approved
    expect((await api('get', `/reviews/packages?level=zone&seasonId=${SEASON}`, 'ZONE')).body).toEqual([]);
    // the package module notifies; the engine sends no generic case notification of its own
    expect(await ds.query(`SELECT 1 FROM notifications WHERE title LIKE 'DEMAND_PACKAGE_REVIEW%'`)).toEqual([]);
  });

  it('a waiting package is due for review in 3 days; then the woreda is reminded every day', async () => {
    const [c] = await ds.query(
      `SELECT id, due_at, created_at FROM workflow_cases WHERE entity_type = 'DEMAND_PACKAGE' AND entity_id = $1`, [K1]
    );
    expect(Math.round((new Date(c.due_at).getTime() - new Date(c.created_at).getTime()) / 3_600_000)).toBe(72);
    await ds.query(`UPDATE workflow_cases SET due_at = now() - interval '1 hour' WHERE id = $1`, [c.id]);
    const out = await t.app.get(WorkflowService).processDeadlines();
    expect(out.reminders).toBeGreaterThanOrEqual(1);
    const notes = await ds.query(
      `SELECT title, link FROM notifications WHERE recipient_role = 'WOREDA' AND recipient_unit_id = 'WOR-OR-ADAMA' AND channel = 'IN_APP' AND title LIKE 'Reminder: Wonji Gefersa demand package%'`
    );
    expect(notes).toEqual([{ title: 'Reminder: Wonji Gefersa demand package waiting 0 day(s)', link: `/reviews/packages/${W1}` }]);
    // the next reminder is a day later
    const [after] = await ds.query(`SELECT due_at FROM workflow_cases WHERE id = $1`, [c.id]);
    expect(new Date(after.due_at).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  });

  it('decisions and adjustments are refused outside the reviewer’s area, level or package type', async () => {
    const approve = { action: 'APPROVE', pin: DEMO_PIN };
    expect((await decide(W1, 'LUME', approve)).status).toBe(403);
    expect((await adjust(W1, 'LUME', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: 1, justification: 'Scope test' })).status).toBe(403);
    // the zone officer cannot approve kebele packages in the woreda's place
    expect((await decide(W1, 'ZONE', approve)).status).toBe(403);
    // decisions are taken on the woreda package, not on a member
    expect((await decide(K1, 'ADAMA', approve)).status).toBe(400);
    expect((await decide(W1, 'ADAMA', { action: 'DISPUTE', comments: 'Only a zone disputes' })).status).toBe(400);
  });

  it('an adjustment needs a justification and is versioned and audited', async () => {
    const urea = (await pkg(K1)).lines.find((l: any) => l.fertilizerType === 'UREA').finalQtl;
    expect((await adjust(W1, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: 1 })).status).toBe(422);
    expect((await adjust(W1, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: urea, justification: 'No change at all' })).status).toBe(400);
    expect((await adjust(W1, 'ADAMA', { memberPackageId: 'PKG-NOPE', fertilizerType: 'UREA', newQtl: 1, justification: 'Not a member' })).status).toBe(400);

    const to = Math.round(urea * 0.8 * 100) / 100;
    const r = await adjust(W1, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: to, justification: 'Flooding in the lowland plots' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ packageId: W1, memberPackageId: K1, memberUnitName: 'Wonji Gefersa', fromQtl: urea, toQtl: to, version: 1, level: 'WOREDA' });
    expect(r.body.changePct).toBeCloseTo(-20, 0);

    const k = await pkg(K1);
    expect(k.lines.find((l: any) => l.fertilizerType === 'UREA')).toMatchObject({ adjustedQtl: to, finalQtl: to });
    expect(k.versions).toEqual([expect.objectContaining({ version: 1, reason: 'ADJUSTMENT', linesBefore: expect.objectContaining({ UREA: urea }), linesAfter: expect.objectContaining({ UREA: to }) })]);
    expect(k.adjustments).toHaveLength(1);
    expect(await lastAudit('PACKAGE_ADJUSTED', K1)).toMatchObject({ old: { UREA: urea }, new: { UREA: to }, details: { packageId: W1, justification: 'Flooding in the lowland plots' } });
    expect(child(await pkg(W1), K1).lines.UREA).toBe(to);

    // a second change is version 2
    expect((await adjust(W1, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: Math.round((to + 1) * 100) / 100, justification: 'Recounted plots: one more quintal' })).body.version).toBe(2);
  });

  it('hold pauses the package and resume continues it', async () => {
    expect((await decide(W1, 'ADAMA', { action: 'HOLD' })).status).toBe(400);
    const held = await decide(W1, 'ADAMA', { action: 'HOLD', comments: 'Waiting for the zone ceiling' });
    expect(held.status).toBe(200);
    expect(held.body.package).toMatchObject({ status: 'HELD', availableActions: ['RESUME'] });
    expect(held.body.package.childPackages.map((c: any) => c.status)).toEqual(['HELD', 'HELD']);
    expect((await decide(W1, 'ADAMA', { action: 'APPROVE', pin: DEMO_PIN })).status).toBe(409);
    expect((await adjust(W1, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: 1, justification: 'While held' })).status).toBe(409);

    const resumed = await decide(W1, 'ADAMA', { action: 'RESUME' });
    expect(resumed.body.package.status).toBe('OPEN');
    expect(resumed.body.package.childPackages.map((c: any) => c.status)).toEqual(['SUBMITTED', 'SUBMITTED']);
  });

  it('partial approval locks the approved kebele, returns the other, and the woreda package waits', async () => {
    expect((await decide(W1, 'ADAMA', {
      action: 'PARTIAL_APPROVE', pin: DEMO_PIN, comments: 'Dungugi Boro to recheck', members: [{ packageId: K1, decision: 'APPROVE' }]
    })).status).toBe(400);
    const r = await decide(W1, 'ADAMA', {
      action: 'PARTIAL_APPROVE', pin: DEMO_PIN, comments: 'Dungugi Boro to recheck',
      members: [{ packageId: K1, decision: 'APPROVE' }, { packageId: K2, decision: 'RETURN', comments: 'Urea above the woreda ceiling' }]
    });
    expect(r.status).toBe(200);
    expect(r.body.forwarded).toBe(false);
    expect(r.body.package.status).toBe('OPEN');
    expect(child(r.body.package, K1)).toMatchObject({ status: 'APPROVED' });
    expect(child(r.body.package, K2)).toMatchObject({ status: 'RETURNED' });
    expect(child(r.body.package, K1).decidedAt).toBeTruthy();
    expect(await caseOf(K1)).toMatchObject({ definition: 'DEMAND_PACKAGE_REVIEW', status: 'APPROVED' });
    expect(await caseOf(K2)).toMatchObject({ status: 'RETURNED' });
    // the approved kebele is locked; nothing else waits
    expect((await adjust(W1, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: 1, justification: 'After approval' })).status).toBe(409);
    expect((await pkg(W1)).availableActions).toEqual([]);

    // the returned kebele's requests are back in its next, open revision; its officers are told
    const k2 = (await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}&unitId=KEB-02`, 'ADMIN')).body;
    expect(k2).toMatchObject({ id: K2R2, status: 'OPEN', memberCount: 1 });
    expect(await ds.query(`SELECT 1 FROM notifications WHERE recipient_role = 'KEBELE' AND recipient_unit_id = 'KEB-02' AND channel = 'IN_APP' AND message = 'Urea above the woreda ceiling'`)).toHaveLength(1);
    expect((await api('get', `/reviews/packages?level=zone&seasonId=${SEASON}`, 'ZONE')).body).toEqual([]);
  });

  it('the resubmitted revision joins the same woreda package; approving it forwards the woreda package to the zone', async () => {
    expect((await api('post', `/reviews/packages/${K2R2}/submit`, 'ADMIN').send({ pin: DEMO_PIN })).status).toBe(200);
    const w = await pkg(W1);
    expect(w.childPackages.map((c: any) => [c.packageId, c.status])).toEqual([[K1, 'APPROVED'], [K2, 'RETURNED'], [K2R2, 'SUBMITTED']]);
    // the returned revision is marked as replaced, and the queue shows only the resubmitted one
    expect(w.childPackages.map((c: any) => c.supersededByRevision)).toEqual([null, 2, null]);
    const woredaQueue = (await api('get', `/reviews/packages?level=woreda&seasonId=${SEASON}`, 'ADAMA')).body;
    expect(woredaQueue.filter((q: any) => q.adminUnitId === 'KEB-02').map((q: any) => [q.id, q.status])).toEqual([[K2R2, 'SUBMITTED']]);
    expect((await api('get', `/reviews/packages?level=woreda&seasonId=${SEASON}&status=RETURNED`, 'ADAMA')).body).toEqual([]);

    const r = await decide(W1, 'ADAMA', { action: 'APPROVE', pin: DEMO_PIN });
    expect(r.status).toBe(200);
    expect(r.body.forwarded).toBe(true);
    expect(r.body.package).toMatchObject({ status: 'SUBMITTED', parentPackageId: Z1, memberCount: 2 });
    expect(r.body.package.signatureId).toMatch(/^SIG-/);
    expect(await caseOf(W1)).toEqual({ definition: 'ZONE_PACKAGE_REVIEW', status: 'SUBMITTED', assignee_unit_id: 'ZONE-OR-ESHEWA' });
    // the forwarded lines are the approved members' final (adjusted) quantities; the returned revision counts for nothing
    const approved = r.body.package.childPackages.filter((c: any) => c.status === 'APPROVED');
    for (const l of r.body.package.lines) {
      expect(l.finalQtl).toBeCloseTo(approved.reduce((s: number, c: any) => s + (c.lines[l.fertilizerType] ?? 0), 0), 2);
    }
    expect(await lastAudit('PACKAGE_FORWARDED', W1)).toMatchObject({ details: { parentPackageId: Z1, memberCount: 2 } });
    expect(await ds.query(`SELECT 1 FROM notifications WHERE recipient_role = 'ZONE' AND recipient_unit_id = 'ZONE-OR-ESHEWA' AND channel = 'IN_APP' AND title = 'Adama Woreda demand package received'`)).toHaveLength(1);

    const zoneQueue = (await api('get', `/reviews/packages?level=zone&seasonId=${SEASON}`, 'ZONE')).body;
    expect(zoneQueue.map((q: any) => [q.id, q.status])).toEqual([[W1, 'SUBMITTED']]);
    expect((await pkg(Z1, 'ZONE')).childPackages.map((c: any) => c.packageId)).toEqual([W1]);
  });

  it('a woreda package returned by the zone is reviewed again by the woreda in its next revision', async () => {
    expect((await decide(Z1, 'ZONE', { action: 'RETURN' })).status).toBe(400);
    const r = await decide(Z1, 'ZONE', { action: 'RETURN', comments: 'Urea for Wonji still too high' });
    expect(r.status).toBe(200);
    expect(child(r.body.package, W1).status).toBe('RETURNED');

    const w2 = await pkg(W2);
    expect(w2).toMatchObject({ status: 'OPEN', revision: 2 });
    expect(w2.childPackages.map((c: any) => [c.packageId, c.status])).toEqual([[K1, 'SUBMITTED'], [K2R2, 'SUBMITTED']]);
    expect((await pkg(W1)).childPackages.every((c: any) => c.released)).toBe(true);
    expect((await pkg(K1)).parentPackageId).toBe(W2);
    // the woreda's earlier adjustment stays; it can adjust again now
    const urea = child(w2, K1).lines.UREA;
    expect((await adjust(W2, 'ADAMA', { memberPackageId: K1, fertilizerType: 'UREA', newQtl: Math.round((urea - 1) * 100) / 100, justification: 'Zone asked for less Urea' })).status).toBe(201);

    const approved = await decide(W2, 'ADAMA', { action: 'APPROVE', pin: DEMO_PIN });
    expect(approved.body).toMatchObject({ forwarded: true, package: { status: 'SUBMITTED', parentPackageId: Z1 } });
    const z = await pkg(Z1, 'ZONE');
    expect(z.childPackages.map((c: any) => [c.packageId, c.status, c.supersededByRevision])).toEqual([[W1, 'RETURNED', 2], [W2, 'SUBMITTED', null]]);
    // the zone's queue no longer shows the returned revision once the woreda has resubmitted
    expect((await api('get', `/reviews/packages?level=zone&seasonId=${SEASON}`, 'ZONE')).body.map((q: any) => [q.id, q.status])).toEqual([[W2, 'SUBMITTED']]);
    expect((await api('get', `/reviews/packages/metrics?level=zone&seasonId=${SEASON}`, 'ZONE')).body.statusCounts).toMatchObject({ SUBMITTED: 1, RETURNED: 0 });
  });

  it('the zone disputes and resumes; its approval submits the zone package to the region', async () => {
    expect((await decide(Z1, 'ZONE', { action: 'HOLD', comments: 'Only a woreda holds' })).status).toBe(400);
    const disputed = await decide(Z1, 'ZONE', { action: 'DISPUTE', comments: 'Adama Urea differs from the extension report' });
    expect(disputed.body.package).toMatchObject({ status: 'DISPUTED', availableActions: ['RESUME'] });
    expect(child(disputed.body.package, W2).status).toBe('DISPUTED');
    expect(await ds.query(`SELECT 1 FROM alerts WHERE dedupe_key = $1`, [`PKG-DISPUTE-${Z1}`])).toHaveLength(1);
    expect(await ds.query(`SELECT 1 FROM notifications WHERE recipient_role = 'REGION' AND recipient_unit_id = 'REG-OROMIA' AND channel = 'IN_APP' AND title = 'East Shewa Zone: demand package disputed'`)).toHaveLength(1);
    expect((await decide(Z1, 'ZONE', { action: 'RESUME' })).body.package.status).toBe('OPEN');

    const r = await decide(Z1, 'ZONE', { action: 'APPROVE', pin: DEMO_PIN });
    expect(r.body).toMatchObject({ forwarded: true, package: { status: 'SUBMITTED', memberCount: 1 } });
    expect(await caseOf(Z1)).toEqual({ definition: 'REGION_PACKAGE_REVIEW', status: 'SUBMITTED', assignee_unit_id: 'REG-OROMIA' });
    // zone total = the approved woreda revision = its approved kebele packages
    const w2 = await pkg(W2);
    expect(r.body.package.totalFinalQtl).toBeCloseTo(w2.totalFinalQtl, 2);
    expect(w2.status).toBe('APPROVED');
  });

  it('dashboard figures count the woreda’s packages and its large adjustments', async () => {
    const m = (await api('get', `/reviews/packages/metrics?level=woreda&seasonId=${SEASON}`, 'ADAMA')).body;
    expect(m.statusCounts).toMatchObject({ APPROVED: 2, RETURNED: 0, SUBMITTED: 0 }); // Dungugi Boro's returned revision 1 was replaced
    expect(m.pendingCount).toBe(0);
    expect(m.byUnit.map((u: any) => u.unitId)).toEqual(['KEB-02', 'KEB-01']); // by name: Dungugi Boro, Wonji Gefersa
    expect(m.avgApprovalHours).toBeGreaterThanOrEqual(0);
    expect(m.adjustmentCount).toBe(3);
    expect(m.largeAdjustmentCount).toBeGreaterThanOrEqual(1);
    expect(m.largeAdjustments[0]).toMatchObject({ memberPackageId: K1 });
    const lume = (await api('get', `/reviews/packages/metrics?level=woreda&seasonId=${SEASON}`, 'LUME')).body;
    expect(lume).toMatchObject({ adjustmentCount: 0, statusCounts: { APPROVED: 0, RETURNED: 0 } });
    expect((await api('get', `/reviews/packages/metrics?level=zone&seasonId=${SEASON}`, 'ZONE')).body.statusCounts).toMatchObject({ APPROVED: 1, RETURNED: 0 });
  });

  it('the audit trail shows the review decisions as field changes (status before and after)', async () => {
    const auditor = await t.loginAs('AUDITOR');
    const r = await t.call('get', `/audit?action=WORKFLOW_APPROVE&target=DEMAND_PACKAGE:${K1}`, auditor);
    expect(r.status).toBe(200);
    const entry = (r.body.items ?? r.body.data ?? r.body)[0];
    expect(entry).toMatchObject({ oldValues: { value: 'SUBMITTED' }, newValues: { value: 'APPROVED' } });
  });

  it('comments on a package mention officers; the generic thread endpoint refuses package threads', async () => {
    const r = await api('post', `/reviews/packages/${W2}/comments`, 'ADAMA').send({ text: 'Thanks @Wonji Gefersa for the quick fix' });
    expect(r.status).toBe(201);
    expect(r.body.mentions).toEqual(['Wonji Gefersa Kebele Officer']);
    expect((await pkg(W2)).comments.map((c: any) => c.text)).toEqual(['Thanks @Wonji Gefersa for the quick fix']);
    expect((await api('post', `/reviews/packages/${W2}/comments`, 'KOKA').send({ text: 'Not my woreda' })).status).toBe(403);
    // package threads are scoped by the package: the unit-thread endpoint does not accept them
    expect((await api('post', '/reviews/comments', 'ADAMA').send({ scopeType: 'DEMAND_PACKAGE', scopeId: W2, text: 'Bypass' })).status).toBe(422);
  });
});
