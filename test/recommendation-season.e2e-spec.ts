import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

describe('Recommendation follows the season timeline (e2e)', () => {
  let t: TestApi;
  let da: string;

  beforeAll(async () => {
    t = await startTestApi();
    da = await t.loginAsUser(SEED_USERS.DA_WONJI);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('the registration preview says which season it is for and where today falls in it', async () => {
    const r = await t.call('get', '/farmers/recommendation?farmSizeHa=2&kebeleId=KEB-01&crop=Maize', da);
    expect(r.status).toBe(200);
    expect(r.body.season).toMatchObject({ seasonId: 'MEHER-2026', type: 'MEHER' });
    expect(['UPCOMING', 'BASAL_WINDOW', 'TOP_DRESS_WINDOW', 'WINDOW_CLOSED', 'ENDED']).toContain(r.body.season.phase);
    expect(r.body.advisories.join(' ')).toContain('Meher 2026');
    expect(Object.keys(r.body.timing).sort()).toEqual(expect.arrayContaining(['NPSB', 'UREA']));
  });

  it('the quantities come from soil and crop, not from the date', async () => {
    const a = await t.call('get', '/farmers/recommendation?farmSizeHa=2&kebeleId=KEB-01&crop=Maize', da);
    const b = await t.call('get', '/farmers/recommendation?farmSizeHa=2&kebeleId=KEB-01&crop=Maize&seasonId=Meher%202026', da);
    expect(b.body.recommendedQtl).toEqual(a.body.recommendedQtl);
  });

  it('an unknown season gives the recommendation without a timeline, not an error', async () => {
    const r = await t.call('get', '/farmers/recommendation?farmSizeHa=2&kebeleId=KEB-01&crop=Maize&seasonId=Nonsense%202099', da);
    expect(r.status).toBe(200);
    expect(r.body.season).toBeUndefined();
    expect(r.body.recommendedQtl.NPSB).toBeGreaterThan(0);
  });

  it('a farmer recommendation carries the season and a timing for each product', async () => {
    const id = (await t.call('get', '/farmers?pageSize=1', da)).body?.items?.[0]?.id ?? (await t.call('get', '/farmers', da)).body?.[0]?.id;
    expect(id).toBeTruthy();
    const r = await t.call('get', `/demand/recommendations/${id}`, da);
    expect(r.status).toBe(200);
    expect(r.body.season.seasonId).toBe('MEHER-2026');
    expect(r.body.recommendations.length).toBeGreaterThan(0);
    expect(r.body.recommendations.every((x: { timing?: string }) => !!x.timing)).toBe(true);
  });
});
