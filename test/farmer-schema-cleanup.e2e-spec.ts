import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

describe('Farmer Schema Cleanup (Stage D e2e - REQ-1.4-010 Schema Normalization)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) =>
    t.call(method, url, tok[who]);

  beforeAll(async () => {
    t = await startTestApi({ seed: true });
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.DA_WONJI = await t.loginAsUser(SEED_USERS.DA_WONJI);
    tok.WONJI = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
  });

  afterAll(async () => {
    await t.close();
  });

  it('verifies farmers table has no physical approval_level column in information_schema', async () => {
    const columns = await ds.query(`
      SELECT column_name, data_type
      FROM information_schema.columns
      WHERE table_name = 'farmers' AND column_name = 'approval_level'
    `);

    expect(columns).toEqual([]);
  });

  it('GET /api/farmers returns dynamically derived approvalLevel for frontend consumers', async () => {
    const res = await api('get', '/farmers', 'DA_WONJI').expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);

    for (const farmer of res.body) {
      expect(farmer.approvalLevel).toBeDefined();
      expect(typeof farmer.approvalLevel).toBe('string');
      // Must be a recognized business status string
      expect([
        'Draft',
        'Pending Kebele Review',
        'Kebele Approved',
        'Woreda Approved',
        'Zone Approved',
        'Region Approved',
        'Returned for Revision',
        'Rejected'
      ]).toContain(farmer.approvalLevel);
    }
  });

  it('GET /api/farmers/:id single-record view returns correct dynamically derived approvalLevel', async () => {
    const listRes = await api('get', '/farmers', 'DA_WONJI').expect(200);
    const farmerId = listRes.body[0].id;

    const detailRes = await api('get', `/farmers/${farmerId}`, 'DA_WONJI').expect(200);
    expect(detailRes.body.id).toBe(farmerId);
    expect(detailRes.body.approvalLevel).toBe(listRes.body[0].approvalLevel);
  });

  it('filtering by approvalLevel dynamically resolves across seasonal demand submissions', async () => {
    const res = await api('get', '/farmers?approvalLevel=Pending Kebele Review', 'DA_WONJI').expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    for (const farmer of res.body) {
      expect(farmer.approvalLevel).toBe('Pending Kebele Review');
    }
  });

  it('updating farmer demographics does not write to legacy approval_level column or reset other seasons', async () => {
    // Register a new pending farmer to test editing
    const newFarmerPayload = {
      firstName: 'Abebe',
      lastName: 'Kebede',
      phone: '0911556677',
      landCertNumber: 'NRLAIS-OR-AD-69999-2026',
      farmSizeHa: 1.25,
      landTenure: 'Owner',
      reqNpsb: 2.5,
      reqUrea: 3,
      consent: true
    };
    const regRes = await api('post', '/farmers', 'DA_WONJI').send(newFarmerPayload).expect(201);
    const farmer = regRes.body;
    expect(farmer.approvalLevel).toBe('Pending Kebele Review');

    const updateRes = await api('patch', `/farmers/${farmer.id}`, 'DA_WONJI').send({
      phone: '0911998877',
      educationLevel: 'Secondary'
    }).expect(200);

    expect(updateRes.body.phone).toBe('0911998877');
    expect(updateRes.body.approvalLevel).toBe('Pending Kebele Review');

    // Verify raw database row in farmers table has no approval_level
    const rawRow = await ds.query(`SELECT * FROM farmers WHERE id = $1`, [farmer.id]);
    expect(rawRow[0]).toBeDefined();
    expect(rawRow[0].approval_level).toBeUndefined();
    expect(rawRow[0].phone).toBe('0911998877');
  });
});
