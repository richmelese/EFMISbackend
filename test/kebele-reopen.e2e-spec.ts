import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
const K1 = packageId(SEASON, 'KEB-01', 1);
const K1R2 = packageId(SEASON, 'KEB-01', 2);
const W1 = packageId(SEASON, 'WOR-OR-ADAMA', 1);

describe('Kebele correction after a woreda return (e2e)', () => {
  let t: TestApi;
  const tok: Record<string, string> = {};
  const api = (method: 'get' | 'post', url: string, who: string) => t.call(method, url, tok[who]);
  const current = async () => (await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}`, 'WONJI')).body;
  const reopen = (body: object) => api('post', '/reviews/kebele/submissions/reopen', 'WONJI').send(body);
  let sub: string;

  beforeAll(async () => {
    t = await startTestApi();
    for (const [k, email] of Object.entries({ WONJI: SEED_USERS.WONJI_KEBELE, ADMIN: SEED_USERS.ADMIN, ADAMA: SEED_USERS.ADAMA_WOREDA })) {
      tok[k] = await t.loginAsUser(email);
    }
    const f = await api('post', '/farmers', 'ADMIN').send({
      firstName: 'Reopen',
      lastName: 'Farmer',
      phone: '0911223388',
      landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-5)}-2026`,
      farmSizeHa: 2,
      landTenure: 'Owner',
      reqNpsb: 2,
      reqUrea: 2.4,
      consent: true,
      kebeleId: 'KEB-01'
    });
    expect(f.status).toBe(201);
    sub = submissionId(SEASON, f.body.id);
    expect(
      (await api('post', `/reviews/kebele/submissions/${sub}/review`, 'WONJI').send({ action: 'APPROVE', pin: DEMO_PIN })).status
    ).toBe(200);
    expect((await current()).id).toBe(K1);
  });

  afterAll(() => t.close());

  it('a request in a package submitted to the woreda cannot be reopened', async () => {
    expect((await api('post', `/reviews/packages/${K1}/submit`, 'WONJI').send({ pin: DEMO_PIN })).status).toBe(200);
    expect((await reopen({ submissionIds: [sub], comments: 'Change the Urea' })).status).toBe(409);
  });

  it('after the woreda returns it, the kebele sees the reason and the requests in the next revision', async () => {
    const r = await api('post', `/reviews/packages/${W1}/decision`, 'ADAMA').send({
      action: 'RETURN',
      comments: 'Urea above the woreda ceiling',
      memberIds: [K1]
    });
    expect(r.status).toBe(200);
    const pkg = await current();
    expect(pkg).toMatchObject({ id: K1R2, status: 'OPEN', lastReturn: { revision: 1, comments: 'Urea above the woreda ceiling' } });
    expect(pkg.members.map((x: any) => x.submissionId)).toContain(sub);
  });

  it('reopening needs a reason and only takes kebele-approved requests', async () => {
    expect((await reopen({ submissionIds: [sub], comments: 'no' })).status).toBe(422);
    expect((await reopen({ submissionIds: ['SUB-NOPE'], comments: 'Change the Urea' })).status).toBe(404);
  });

  it('a reopened request leaves the package and waits for kebele review; re-approved with a new quantity it comes back', async () => {
    const before = await current();
    const r = await reopen({ submissionIds: [sub], comments: 'Woreda asked for less Urea' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ reopened: [sub] });

    const after = await current();
    expect(after.members.map((x: any) => x.submissionId)).not.toContain(sub);
    expect(after.totalApprovedQtl).toBeLessThan(before.totalApprovedQtl);
    const queue = (await api('get', `/reviews/kebele/queue?seasonId=${SEASON}`, 'WONJI')).body;
    expect(queue.find((q: any) => q.id === sub)).toMatchObject({ status: 'SUBMITTED' });
    expect((await reopen({ submissionIds: [sub], comments: 'Again please' })).status).toBe(409);

    const approved = await api('post', `/reviews/kebele/submissions/${sub}/review`, 'WONJI').send({
      action: 'APPROVE',
      pin: DEMO_PIN,
      lines: [{ fertilizerType: 'UREA', decision: 'APPROVE', approvedQtl: 1.5 }]
    });
    expect(approved.status).toBe(200);
    const back = (await current()).members.find((x: any) => x.submissionId === sub);
    expect(back.lines.UREA).toBe(1.5);
  });
});
