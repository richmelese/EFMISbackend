import { DataSource } from 'typeorm';
import { REGION_SEED_PASSWORD as GONDAR_PASSWORD } from '../src/database/seeds/data/region-seed';
import { CENTRAL_GONDAR } from '../src/database/seeds/data/amhara/central-gondar';
const GONDAR_USERS = CENTRAL_GONDAR.users;
import { startTestApi, TestApi } from './helpers/e2e';

describe('Central Gondar seed data (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  const login = async (email: string, password = GONDAR_PASSWORD) => {
    const r = await t.call('post', '/auth/login').send({ email, password });
    return r;
  };

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
  });
  afterAll(() => t.close());

  it('the zone, woreda and both kebeles exist as admin units under Amhara, with their scope path', async () => {
    const rows = await ds.query(`SELECT id, type, parent_id, name FROM admin_units WHERE id IN ('ZONE-ZN-CG', 'WOR-WD-ALEFA', 'KEB-KB-01', 'KEB-AM-ZN-WD-ALEFA-KB-02') ORDER BY nlevel(path)`);
    expect(rows).toEqual([
      { id: 'ZONE-ZN-CG', type: 'ZONE', parent_id: 'REG-AMHARA', name: 'Central Gondar' },
      { id: 'WOR-WD-ALEFA', type: 'WOREDA', parent_id: 'ZONE-ZN-CG', name: 'Alefa' },
      { id: 'KEB-KB-01', type: 'KEBELE', parent_id: 'WOR-WD-ALEFA', name: 'Kebele 01' },
      { id: 'KEB-AM-ZN-WD-ALEFA-KB-02', type: 'KEBELE', parent_id: 'WOR-WD-ALEFA', name: 'Kebele 02' }
    ]);
  });

  it('the six users keep their emails and unit, and sign in with Password123! (not with the demo password)', async () => {
    expect(GONDAR_USERS).toHaveLength(6);
    for (const [id, , email, , role, scope] of GONDAR_USERS) {
      const u = (await ds.query(`SELECT role, admin_unit_id, active FROM users WHERE id = $1 AND email = $2`, [id, email]))[0];
      expect(u).toMatchObject({ role, active: true });
      expect(u.admin_unit_id).toBe(scope.kebele ?? scope.woreda ?? scope.zone);
      const ok = await login(email);
      expect(ok.status).toBe(200);
      expect((await login(email, 'Efmis@2026')).status).toBe(401);
    }
  });

  it('20 farmers wait for kebele review: 10 per kebele, each with a farm, two demand lines and a DA of their kebele', async () => {
    const rows = await ds.query(
      `SELECT f.kebele_id, count(*)::int AS n, count(DISTINCT fm.id)::int AS farms, count(l.id)::int AS lines, bool_and(f.approval_level = 'Pending Kebele Review') AS pending,
              bool_and(s.status = 'SUBMITTED') AS submitted, bool_and(l.approved_qtl IS NULL) AS none_approved, count(DISTINCT f.da_user_id)::int AS das
       FROM farmers f JOIN farms fm ON fm.farmer_id = f.id JOIN demand_submissions s ON s.farmer_id = f.id JOIN demand_lines l ON l.submission_id = s.id
       WHERE f.woreda_id = 'WOR-WD-ALEFA' GROUP BY f.kebele_id ORDER BY f.kebele_id`
    );
    // n counts farmer x line rows: 10 farmers x 2 lines
    expect(rows).toEqual([
      { kebele_id: 'KEB-AM-ZN-WD-ALEFA-KB-02', n: 20, farms: 10, lines: 20, pending: true, submitted: true, none_approved: true, das: 1 },
      { kebele_id: 'KEB-KB-01', n: 20, farms: 10, lines: 20, pending: true, submitted: true, none_approved: true, das: 1 }
    ]);
    const ids = await ds.query(`SELECT min(id) AS first, max(id) AS last FROM farmers WHERE woreda_id = 'WOR-WD-ALEFA'`);
    expect(ids[0]).toEqual({ first: 'FARM-2026-04825', last: 'FARM-2026-04844' });
  });

  it('the kebele officer sees the pending requests of their own kebele only', async () => {
    const [, , email] = GONDAR_USERS.find((u) => u[0] === 'U-KEBELE-MW3M554U24B7')!;
    const token = (await login(email)).body.token;
    const queue = await t.call('get', '/reviews/kebele/queue?seasonId=MEHER-2026', token);
    expect(queue.status).toBe(200);
    const items = queue.body.items ?? queue.body;
    expect(items.length).toBe(10);
  });

  it('a new farmer registered after the seed gets the next id (no collision)', async () => {
    const [, , email] = GONDAR_USERS.find((u) => u[0] === 'U-DA-MW3M3EXPBBDC')!;
    const token = (await login(email)).body.token;
    const r = await t.call('post', '/farmers', token).send({
      firstName: 'Seed', lastName: 'Check', phone: '0911000099', landCertNumber: 'NRLAIS-AM-CG-99001-2026', farmSizeHa: 1, landTenure: 'Owner', reqNpsb: 1, reqUrea: 1, consent: true
    });
    expect(r.status).toBe(201);
    expect(r.body.id).toBe('FARM-2026-05031');
  });
});
