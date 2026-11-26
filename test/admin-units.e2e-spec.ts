import { DataSource } from 'typeorm';
import { DEMO_PASSWORD } from '../src/database/seeds/seed.service';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

describe('Admin units & users at every level (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let admin: string;
  let woreda: string;

  const api = (method: 'get' | 'post' | 'patch', url: string, token = admin) => t.call(method, url, token);
  const csv = (text: string, dryRun: boolean) =>
    t.call('post', '/v1/admin-units/import', admin).field('dryRun', String(dryRun)).attach('file', Buffer.from(text, 'utf8'), { filename: 'units.csv', contentType: 'text/csv' });
  const lastAudit = async (action: string, target: string) => {
    const [r] = await ds.query(`SELECT details, old_values, new_values, unit_id FROM audit_log WHERE action = $1 AND target = $2 ORDER BY seq DESC LIMIT 1`, [action, target]);
    const parse = (v: string | null) => (v ? JSON.parse(v) : null);
    return { details: parse(r.details), old: parse(r.old_values), new: parse(r.new_values), unitId: r.unit_id };
  };

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    admin = await t.loginAs('ADMIN');
    woreda = await t.loginAsUser(SEED_USERS.ADAMA_WOREDA);
  });

  afterAll(async () => {
    await t?.close();
  });

  describe('roles', () => {
    it('adds VIEWER, UNION and PC with default permissions, and the special approvers', async () => {
      const roles = (await api('get', '/roles')).body as Array<{ id: string; baseRole: string; isSystem: boolean; permissions: string[]; unitTypes: unknown }>;
      const byId = new Map(roles.map(r => [r.id, r]));
      expect(byId.get('VIEWER')).toMatchObject({ isSystem: true, unitTypes: 'ANY' });
      expect(byId.get('VIEWER')!.permissions).toEqual(expect.arrayContaining(['farmers:read', 'aggregation:read']));
      expect(byId.get('UNION')).toMatchObject({ isSystem: true, unitTypes: ['UNION'] });
      expect(byId.get('PC')!.permissions).toContain('quota:read');
      expect(byId.get('REGIONAL_BUREAU_HEAD')).toMatchObject({ isSystem: false, baseRole: 'REGION', unitTypes: ['REGION', 'CITY_ADMIN'] });
      expect(byId.get('REGIONAL_BUREAU_HEAD')!.permissions).toContain('region:submit');
      expect(byId.get('FTWG_CHAIR')!.permissions).toContain('document:sign');
      expect(byId.get('MOA_STATE_MINISTER')).toMatchObject({ baseRole: 'MOA' });
      expect(byId.get('ADMIN')!.permissions).toContain('units:manage');
    });
  });

  describe('create and edit', () => {
    it('creates a union under a zone and a PC under it, audited', async () => {
      const union = await api('post', '/v1/admin-units').send({ type: 'UNION', parentId: 'ZONE-OR-ESHEWA', code: 'ADU', name: 'Adama Farmers Union', nameAm: 'አዳማ ዩኒየን' });
      expect(union.status).toBe(201);
      expect(union.body).toMatchObject({ id: 'UNI-ADU', type: 'UNION', parentId: 'ZONE-OR-ESHEWA', active: true });
      expect(union.body.path).toMatch(/\.ZONE_OR_ESHEWA\.UNI_ADU$/);
      expect(await lastAudit('UNIT_CREATED', 'UNI-ADU')).toMatchObject({ new: { name: 'Adama Farmers Union' }, unitId: 'UNI-ADU' });

      const pc = await api('post', '/v1/admin-units').send({ type: 'PC', parentId: 'UNI-ADU', id: 'PC-WONJI', name: 'Wonji Primary Cooperative' });
      expect(pc.status).toBe(201);
      expect(pc.body.path).toMatch(/\.UNI_ADU\.PC_WONJI$/);
    });

    it('enforces parent types, region codes and unique codes', async () => {
      const kebeleUnderZone = await api('post', '/v1/admin-units').send({ type: 'KEBELE', parentId: 'ZONE-OR-ESHEWA', name: 'Wrong place' });
      expect(kebeleUnderZone.status).toBe(422);
      expect(kebeleUnderZone.body.error.details.allowedParentTypes).toEqual(['WOREDA', 'SPECIAL_WOREDA']);
      expect((await api('post', '/v1/admin-units').send({ type: 'REGION', parentId: 'ET', name: 'No code' })).status).toBe(422);
      expect((await api('post', '/v1/admin-units').send({ type: 'UNION', parentId: 'WOR-OR-LUME', code: 'adu', name: 'Same code' })).status).toBe(409);
      expect((await api('post', '/v1/admin-units').send({ type: 'COUNTRY', parentId: 'ET', name: 'Second root' })).status).toBe(422);
    });

    it('mirrors a new kebele into the legacy table, so farmer registration can use it', async () => {
      const keb = await api('post', '/v1/admin-units').send({ type: 'KEBELE', parentId: 'WOR-OR-ADAMA', id: 'KEB-NEW-01', name: 'New Kebele' });
      expect(keb.status).toBe(201);
      expect(await ds.query(`SELECT woreda_id, name FROM kebeles WHERE id = 'KEB-NEW-01'`)).toEqual([{ woreda_id: 'WOR-OR-ADAMA', name: 'New Kebele' }]);

      const renamed = await api('patch', '/v1/admin-units/KEB-NEW-01').send({ name: 'Renamed Kebele', nameOm: 'Ganda Haaraa' });
      expect(renamed.body).toMatchObject({ name: 'Renamed Kebele', nameOm: 'Ganda Haaraa' });
      expect((await ds.query(`SELECT name FROM kebeles WHERE id = 'KEB-NEW-01'`))[0].name).toBe('Renamed Kebele');
      expect(await lastAudit('UNIT_UPDATED', 'KEB-NEW-01')).toEqual({
        details: null, old: { name: 'New Kebele', nameOm: null }, new: { name: 'Renamed Kebele', nameOm: 'Ganda Haaraa' }, unitId: 'KEB-NEW-01'
      });
    });

    it('needs units:manage', async () => {
      const r = await api('post', '/v1/admin-units', woreda).send({ type: 'PC', parentId: 'KEB-01', name: 'Not allowed' });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('move', () => {
    it('moves a union with its PCs, rewriting the subtree paths', async () => {
      const moved = await api('post', '/v1/admin-units/UNI-ADU/move').send({ parentId: 'WOR-OR-LUME' });
      expect(moved.status).toBe(200);
      expect(moved.body.path).toMatch(/\.WOR_OR_LUME\.UNI_ADU$/);
      expect((await api('get', '/v1/admin-units/PC-WONJI')).body.ancestors.map((a: { id: string }) => a.id)).toEqual(['ET', 'REG-OROMIA', 'ZONE-OR-ESHEWA', 'WOR-OR-LUME', 'UNI-ADU']);
      expect(await lastAudit('UNIT_MOVED', 'UNI-ADU')).toMatchObject({ old: { parentId: 'ZONE-OR-ESHEWA' }, new: { parentId: 'WOR-OR-LUME' }, details: { unitsMoved: 2 } });
    });

    it('refuses cycles and wrong parent types', async () => {
      expect((await api('post', '/v1/admin-units/UNI-ADU/move').send({ parentId: 'PC-WONJI' })).status).toBe(422);
      expect((await api('post', '/v1/admin-units/PC-WONJI/move').send({ parentId: 'REG-OROMIA' })).status).toBe(422);
    });

    it('refuses to move a woreda whose records keep its legacy chain', async () => {
      expect((await api('post', '/v1/admin-units').send({ type: 'ZONE', parentId: 'REG-OROMIA', id: 'ZONE-OR-TEST', name: 'Test Zone' })).status).toBe(201);
      const r = await api('post', '/v1/admin-units/WOR-OR-ADAMA/move').send({ parentId: 'ZONE-OR-TEST' });
      expect(r.status).toBe(409);
      expect(r.body.error.details.referencedBy).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'farmers' })]));
    });

    it('moves a woreda nothing refers to, in the tree and the legacy table', async () => {
      expect((await api('post', '/v1/admin-units').send({ type: 'WOREDA', parentId: 'ZONE-OR-ESHEWA', id: 'WOR-OR-TEST', name: 'Test Woreda' })).status).toBe(201);
      expect((await api('post', '/v1/admin-units/WOR-OR-TEST/move').send({ parentId: 'ZONE-OR-TEST' })).status).toBe(200);
      expect((await ds.query(`SELECT zone_id FROM woredas WHERE id = 'WOR-OR-TEST'`))[0].zone_id).toBe('ZONE-OR-TEST');
    });
  });

  describe('deactivate', () => {
    it('deactivates a unit together with everything inside it', async () => {
      expect((await api('post', '/v1/admin-units/PC-WONJI/deactivate').send({ reason: 'Closed' })).body.active).toBe(false);
      expect((await api('post', '/v1/admin-units', admin).send({ type: 'PC', parentId: 'PC-WONJI', name: 'x' })).status).toBe(422);
      expect((await api('post', '/v1/admin-units/PC-WONJI/reactivate')).body.active).toBe(true);
      expect((await api('post', '/v1/admin-units/UNI-ADU/deactivate').send({ reason: 'Merged' })).body.active).toBe(false);
      expect((await api('get', '/v1/admin-units/PC-WONJI')).body.active).toBe(false);
      expect((await api('post', '/v1/admin-units/UNI-ADU/reactivate')).body.active).toBe(true);
    });
  });

  describe('users at any level', () => {
    const base = { password: DEMO_PASSWORD, mustChangePassword: false };

    it('creates a union user from one unit id, deriving the legacy chain', async () => {
      const r = await api('post', '/users').send({ ...base, name: 'Union Clerk', email: 'clerk@adama-union.et', role: 'UNION', adminUnitId: 'UNI-ADU' });
      expect(r.status).toBe(201);
      expect(r.body.user).toMatchObject({ adminUnitId: 'UNI-ADU', regionId: 'REG-OROMIA', zoneId: 'ZONE-OR-ESHEWA', woredaId: 'WOR-OR-LUME', kebeleId: null });
    });

    it('checks that the role fits the unit type', async () => {
      const wrong = await api('post', '/users').send({ ...base, name: 'Wrong Unit', email: 'wrong@efmis.gov.et', role: 'PC', adminUnitId: 'UNI-ADU' });
      expect(wrong.status).toBe(422);
      expect(wrong.body.error.details.allowedUnitTypes).toEqual(['PC']);
      expect((await api('post', '/users').send({ ...base, name: 'No Unit', email: 'nounit@efmis.gov.et', role: 'VIEWER' })).status).toBe(422);
      const viewer = await api('post', '/users').send({ ...base, name: 'Area Viewer', email: 'viewer@efmis.gov.et', role: 'VIEWER', adminUnitId: 'WOR-OR-ADAMA' });
      expect(viewer.status).toBe(201);
    });

    it('keeps union and PC web sign-in off until MoA confirms (decision 2)', async () => {
      const r = await t.call('post', '/auth/login').send({ email: 'clerk@adama-union.et', password: DEMO_PASSWORD });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('LOGIN_DISABLED');
    });

    it('a viewer reads only their own area', async () => {
      const token = await t.loginAsUser('viewer@efmis.gov.et');
      expect((await t.call('get', '/v1/admin-units/tree', token)).body.map((u: { id: string }) => u.id)).toEqual(['WOR-OR-ADAMA']);
      expect((await t.call('get', '/v1/admin-units/WOR-OR-LUME/children', token)).status).toBe(403);
    });

    it('lists the users of a unit subtree', async () => {
      const r = await api('get', '/users?unitId=WOR-OR-LUME');
      expect(r.body.items.map((u: { email: string }) => u.email)).toEqual(expect.arrayContaining(['clerk@adama-union.et', SEED_USERS.LUME_WOREDA]));
      expect(r.body.items.map((u: { email: string }) => u.email)).not.toContain(SEED_USERS.ADAMA_WOREDA);
    });
  });

  describe('CSV import', () => {
    const header = 'type,id,code,name,name_am,parent,sort';

    it('reports every row in a dry run and writes nothing when a row is invalid', async () => {
      const r = await csv(`${header}\nUNION,UNI-LUME,LMU,Lume Union,ሉሜ ዩኒየን,WOR-OR-LUME,1\nPC,PC-KOKA,,Koka Cooperative,,UNI-LUME,\nPC,,,Orphan,,NO-SUCH-UNIT,\n`, false);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ dryRun: false, applied: false, created: 2, errors: 1 });
      expect(r.body.rows[2]).toMatchObject({ line: 4, action: 'ERROR', message: 'Unknown parent NO-SUCH-UNIT' });
      expect(await ds.query(`SELECT id FROM admin_units WHERE id IN ('UNI-LUME', 'PC-KOKA')`)).toEqual([]);
    });

    it('applies a valid file, then reports the same file as unchanged', async () => {
      const file = `${header}\nUNION,UNI-LUME,LMU,Lume Union,ሉሜ ዩኒየን,WOR-OR-LUME,1\nPC,PC-KOKA,,Koka Cooperative,,UNI-LUME,\n`;
      expect((await csv(file, true)).body).toMatchObject({ dryRun: true, applied: false, created: 2, errors: 0 });
      expect(await ds.query(`SELECT id FROM admin_units WHERE id = 'UNI-LUME'`)).toEqual([]);
      expect((await csv(file, false)).body).toMatchObject({ applied: true, created: 2 });
      expect((await api('get', '/v1/admin-units/PC-KOKA')).body.ancestors.map((a: { id: string }) => a.id)).toContain('UNI-LUME');
      expect((await csv(file, false)).body).toMatchObject({ applied: true, created: 0, unchanged: 2 });
      expect((await csv(file.replace('Koka Cooperative', 'Koka Multipurpose Cooperative'), false)).body).toMatchObject({ updated: 1, unchanged: 1 });
    });

    it('rejects other unit types and a missing column', async () => {
      expect((await csv('type,name,parent\nKEBELE,Not importable,WOR-OR-LUME\n', true)).body.rows[0].message).toMatch(/type must be one of/);
      expect((await csv('type,name\nUNION,No parent\n', true)).status).toBe(422);
    });
  });
  describe('Region boundaries', () => {
    const mine = async (email: string) => (await t.call('get', '/v1/admin-units/boundary/mine', await t.loginAsUser(email))).body.boundary;

    it('registers the 2023 regions and gives every region an outline', async () => {
      const regions = await ds.query(`SELECT id FROM admin_units WHERE type = 'REGION'`);
      const ids = regions.map((r: { id: string }) => r.id);
      expect(ids).toEqual(expect.arrayContaining(['REG-AFAR', 'REG-ADDIS', 'REG-DIREDAWA', 'REG-HARARI', 'REG-CENTRAL', 'REG-SOUTH', 'REG-SOUTHWEST']));
      const withOutline = await ds.query(`SELECT unit_id FROM admin_unit_boundaries`);
      expect(withOutline.map((r: { unit_id: string }) => r.unit_id).sort()).toEqual([...ids].sort());
    });

    it('limits every level under Oromia to the Oromia outline', async () => {
      for (const email of [SEED_USERS.OROMIA_REGION, SEED_USERS.EAST_SHEWA_ZONE, SEED_USERS.ADAMA_WOREDA, SEED_USERS.WONJI_KEBELE, SEED_USERS.DA_WONJI]) {
        const b = await mine(email);
        expect(b).toMatchObject({ unitId: 'REG-OROMIA', unitName: expect.stringMatching(/Oromia/) });
        expect(b.geometry.type).toBe('MultiPolygon');
        const [minLng, minLat, maxLng, maxLat] = b.bbox;
        expect(minLng).toBeLessThan(maxLng);
        expect(minLat).toBeLessThan(maxLat);
      }
    });

    it('gives Amhara users the Amhara outline and national roles none', async () => {
      expect((await mine(SEED_USERS.AMHARA_EXPERT)).unitId).toBe('REG-AMHARA');
      expect(await mine(SEED_USERS.MOA)).toBeNull();
    });
  });
});
