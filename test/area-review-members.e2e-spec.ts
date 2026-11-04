// Phase 5: a woreda decides on one kebele package at a time. Approving one kebele leaves the others waiting, and the
// woreda package goes to the zone only when the last one is approved (memberIds on the decision).
import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
const K1 = packageId(SEASON, 'KEB-01', 1);
const K3 = packageId(SEASON, 'KEB-03', 1);
const K3R2 = packageId(SEASON, 'KEB-03', 2);
const W1 = packageId(SEASON, 'WOR-OR-ADAMA', 1);

describe('Area review: one kebele at a time (e2e)', () => {
  let t: TestApi;
  const tok: Record<string, string> = {};
  const api = (method: 'get' | 'post', url: string, who: string) => t.call(method, url, tok[who]);
  const status = async (id: string) => (await api('get', `/reviews/packages/${id}`, 'ADAMA')).body.status;

  beforeAll(async () => {
    t = await startTestApi();
    for (const [k, email] of Object.entries({ WONJI: SEED_USERS.WONJI_KEBELE, ADMIN: SEED_USERS.ADMIN, ADAMA: SEED_USERS.ADAMA_WOREDA })) {
      tok[k] = await t.loginAsUser(email);
    }
    // Boku Shenen (KEB-03, Adama) has no kebele officer: the administrator registers, approves and submits
    const r = await api('post', '/farmers', 'ADMIN').send({
      firstName: 'Boku', lastName: 'Farmer', phone: '0911223366', landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-5)}-2026`,
      farmSizeHa: 2, landTenure: 'Owner', reqNpsb: 2, reqUrea: 2.4, consent: true, kebeleId: 'KEB-03'
    });
    expect(r.status).toBe(201);
    expect((await api('post', `/reviews/kebele/submissions/${submissionId(SEASON, r.body.id)}/review`, 'ADMIN').send({ action: 'APPROVE', pin: DEMO_PIN })).status).toBe(200);
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}&unitId=KEB-03`, 'ADMIN')).body.id).toBe(K3);
    expect((await api('post', `/reviews/packages/${K3}/submit`, 'ADMIN').send({ pin: DEMO_PIN })).status).toBe(200);
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}`, 'WONJI')).body.id).toBe(K1);
    expect((await api('post', `/reviews/packages/${K1}/submit`, 'WONJI').send({ pin: DEMO_PIN })).status).toBe(200);
  });

  afterAll(() => t.close());

  it('approving one kebele leaves the other waiting; the woreda package is not forwarded', async () => {
    const r = await api('post', `/reviews/packages/${W1}/decision`, 'ADAMA').send({ action: 'APPROVE', pin: DEMO_PIN, memberIds: [K3] });
    expect(r.status).toBe(200);
    expect(r.body.forwarded).toBe(false);
    expect(r.body.package.status).toBe('OPEN');
    expect(r.body.package.childPackages.map((c: any) => [c.packageId, c.status]).sort()).toEqual([[K1, 'SUBMITTED'], [K3, 'APPROVED']]);
    expect(await status(K1)).toBe('SUBMITTED');
    // the other kebele can still be adjusted and decided
    expect(r.body.package.availableActions).toEqual(expect.arrayContaining(['APPROVE', 'RETURN', 'ADJUST']));
  });

  it('a kebele that is no longer waiting cannot be decided again', async () => {
    expect((await api('post', `/reviews/packages/${W1}/decision`, 'ADAMA').send({ action: 'APPROVE', pin: DEMO_PIN, memberIds: [K3] })).status).toBe(400);
  });

  it('a later revision of an approved kebele adds to it: both stay in the queue, neither is replaced', async () => {
    const f = await api('post', '/farmers', 'ADMIN').send({
      firstName: 'Late', lastName: 'Farmer', phone: '0911223377', landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-5)}-2027`,
      farmSizeHa: 1, landTenure: 'Owner', reqNpsb: 1, reqUrea: 1.2, consent: true, kebeleId: 'KEB-03'
    });
    expect(f.status).toBe(201);
    expect((await api('post', `/reviews/kebele/submissions/${submissionId(SEASON, f.body.id)}/review`, 'ADMIN').send({ action: 'APPROVE', pin: DEMO_PIN })).status).toBe(200);
    expect((await api('post', `/reviews/packages/${K3R2}/submit`, 'ADMIN').send({ pin: DEMO_PIN })).status).toBe(200);
    const w = (await api('get', `/reviews/packages/${W1}`, 'ADAMA')).body;
    expect(w.childPackages.filter((c: any) => c.adminUnitId === 'KEB-03').map((c: any) => [c.packageId, c.status, c.supersededByRevision]))
      .toEqual([[K3, 'APPROVED', null], [K3R2, 'SUBMITTED', null]]);
    const queue = (await api('get', `/reviews/packages?level=woreda&seasonId=${SEASON}`, 'ADAMA')).body;
    expect(queue.filter((q: any) => q.adminUnitId === 'KEB-03').map((q: any) => q.id).sort()).toEqual([K3, K3R2]);
  });

  it('holding one kebele pauses only it: the others are decided, and the woreda package waits for it', async () => {
    const decide = (body: object) => api('post', `/reviews/packages/${W1}/decision`, 'ADAMA').send(body);
    expect((await decide({ action: 'HOLD', memberIds: [K1] })).status).toBe(400); // a reason is required
    const held = await decide({ action: 'HOLD', comments: 'Checking the Urea figures in the field', memberIds: [K1] });
    expect(held.status).toBe(200);
    expect(held.body.package.status).toBe('OPEN');
    expect(await status(K1)).toBe('HELD');
    expect(held.body.package.availableActions).toEqual(expect.arrayContaining(['APPROVE', 'HOLD', 'RESUME']));
    // the other kebele is approved; nothing goes to the zone while one is held
    const approved = await decide({ action: 'APPROVE', pin: DEMO_PIN, memberIds: [K3R2] });
    expect(approved.body).toMatchObject({ forwarded: false, package: { status: 'OPEN' } });
    expect(approved.body.package.availableActions).toEqual(['RESUME']);
    expect((await decide({ action: 'RESUME', memberIds: [K3R2] })).status).toBe(400); // not on hold
    const resumed = await decide({ action: 'RESUME', memberIds: [K1] });
    expect(resumed.status).toBe(200);
    expect(await status(K1)).toBe('SUBMITTED');
  });

  it('approving the last waiting kebele forwards the woreda package', async () => {
    const r = await api('post', `/reviews/packages/${W1}/decision`, 'ADAMA').send({ action: 'APPROVE', pin: DEMO_PIN, memberIds: [K1] });
    expect(r.body).toMatchObject({ forwarded: true, package: { status: 'SUBMITTED', memberCount: 3 } });
  });
});
