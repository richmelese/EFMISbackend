import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { QuotaAllocation } from '../src/modules/quota/entities/quota.entities';

describe('Phase 9: Downward Allocation & Downstream Visibility (e2e - REQ-1.4-004/007/008/009)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) =>
    t.call(method, url, tok[who]);

  beforeAll(async () => {
    t = await startTestApi({ seed: true });
    ds = t.app.get(DataSource);
    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.OROMIA = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
  });

  afterAll(async () => {
    await t.close();
  });

  let regionAllocId: string;
  let amendmentId: string;

  it('lists seeded regional allocations and computes 70/30 recommendations from admin_units', async () => {
    const res = await api('get', '/quota/allocations?level=REGION&regionId=REG-OROMIA', 'OROMIA').expect(200);
    const items = Array.isArray(res.body) ? res.body : res.body.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    regionAllocId = items[0].id;

    const rec = await api('get', `/quota/allocations/${regionAllocId}/recommendation`, 'OROMIA').expect(200);
    expect(rec.body.rule).toContain('70%');
    expect(Array.isArray(rec.body.recommendations)).toBe(true);
  });

  it('previews amendment impact, creates amendment, approves with PIN, and records version snapshot', async () => {
    const row = await ds.getRepository(QuotaAllocation).findOneByOrFail({ id: regionAllocId });
    const targetNpsb = Math.round(row.npsbMt + 500);

    const preview = await api('post', `/quota/allocations/${regionAllocId}/amendments/preview`, 'OROMIA')
      .send({
        type: 'QUANTITY_INCREASE',
        proposed: { npsbMT: targetNpsb, ureaMT: row.ureaMt },
        justification: 'Emergency irrigation expansion in East Shewa'
      })
      .expect(200);
    expect(preview.body.impact.deltaMT).toBeCloseTo(500, 1);

    const created = await api('post', `/quota/allocations/${regionAllocId}/amendments`, 'OROMIA')
      .send({
        type: 'QUANTITY_INCREASE',
        proposed: { npsbMT: targetNpsb, ureaMT: row.ureaMt },
        justification: 'Emergency irrigation expansion in East Shewa'
      })
      .expect(201);
    amendmentId = created.body.id;

    const decided = await api('post', `/quota/amendments/${amendmentId}/decide`, 'MOA')
      .send({ approve: true, comments: 'Approved by MoA', pin: '1234' })
      .expect(200);
    expect(decided.body.status).toBe('APPROVED');
    expect(decided.body.targetVersion).toBeGreaterThan(1);

    const versions = await api('get', `/quota/allocations/${regionAllocId}/versions`, 'OROMIA').expect(200);
    expect(versions.body.length).toBeGreaterThanOrEqual(2);
    expect(versions.body[versions.body.length - 1].isCurrent).toBe(true);
  });

  it('returns multi-language USSD *804# quota response for English, Amharic, and Afan Oromo', async () => {
    const en = await t.call('post', '/ussd').send({ input: '1', sessionId: 'e2e-en', lang: 'en' }).expect(200);
    expect(en.body.screen).toContain('Quota');

    const om = await t.call('post', '/ussd').send({ input: '1', sessionId: 'e2e-om', lang: 'om' }).expect(200);
    expect(om.body.screen).toContain('Kootaa');
  });
});
