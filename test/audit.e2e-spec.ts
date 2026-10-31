// Phase 1 Stage D (REQ-1.7-002): the audit trail records the unit and the old / new values of every user, role, unit
// and permission change, failed sign-ins and views / exports of sensitive data; an auditor searches it by user, action,
// unit (with sub-units) and date, exports it to CSV, Excel and PDF, and sees the auditor dashboard. The chain still
// verifies across entries written before and after the new columns.
import { DataSource } from 'typeorm';
import { DEMO_PASSWORD } from '../src/database/seeds/seed.service';
import { nowStamp, sha256 } from '../src/common/utils/helpers';
import { AuditService } from '../src/modules/audit/audit.service';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const TODAY = nowStamp().slice(0, 10);
const ADAMA_FARMER = 'FARM-2026-04821'; // Wonji kebele (KEB-01), Adama woreda

describe('Audit trail: search, export, dashboard (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let admin: string;
  let auditor: string;
  const ids: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'patch' | 'delete', url: string, token: string) => t.call(method, url, token);
  const search = async (query: string, token = auditor) => {
    const r = await api('get', `/audit?${query}`, token);
    expect(r.status).toBe(200);
    return r.body as { items: any[]; total: number; page: number; pageSize: number };
  };
  /** Binary body for supertest (xlsx / pdf). */
  const binary = (res: any, cb: (err: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    admin = await t.loginAs('ADMIN');
    auditor = await t.loginAs('AUDITOR');

    // Stage A–C activity the auditor will look for: a PC under Wonji kebele, a user there, a role change, a
    // deactivation, a custom role and failed sign-ins.
    expect((await api('post', '/v1/admin-units', admin).send({ type: 'PC', parentId: 'KEB-01', id: 'PC-AUDIT', name: 'Audit Test Cooperative' })).status).toBe(201);
    expect((await api('patch', '/v1/admin-units/PC-AUDIT', admin).send({ name: 'Audit Test Cooperative Ltd' })).status).toBe(200);
    const pcUser = await api('post', '/users', admin)
      .send({ name: 'Audit PC Manager', email: 'pc.audit@efmis.test', role: 'PC', adminUnitId: 'PC-AUDIT', password: DEMO_PASSWORD, mustChangePassword: false });
    expect(pcUser.status).toBe(201);
    ids.pcUser = pcUser.body.user.id;
    const da = await api('post', '/users', admin)
      .send({ name: 'Audit Kebele DA', email: 'da.audit@efmis.test', role: 'DA', adminUnitId: 'KEB-01', password: DEMO_PASSWORD, mustChangePassword: false });
    expect(da.status).toBe(201);
    ids.da = da.body.user.id;
    expect((await api('patch', `/users/${ids.da}`, admin).send({ role: 'KEBELE' })).status).toBe(200);
    expect((await api('post', `/users/${ids.pcUser}/deactivate`, admin).send({ reason: 'Left the cooperative' })).status).toBe(200);
    expect((await api('post', '/roles', admin).send({ id: 'AUDIT_TEST_ROLE', name: 'Audit test role', baseRole: 'VIEWER', permissions: ['farmers:read'] })).status).toBe(201);
    expect((await api('patch', '/roles/AUDIT_TEST_ROLE', admin).send({ name: 'Audit test role (renamed)', permissions: ['farmers:read', 'aggregation:read'] })).status).toBe(200);

    expect((await t.call('post', '/auth/login').send({ email: 'da.audit@efmis.test', password: 'Wrong-Password-1' })).status).toBe(401);
    expect((await t.call('post', '/auth/login').send({ email: 'nobody@efmis.test', password: 'Wrong-Password-1' })).status).toBe(401);
  });

  afterAll(async () => {
    await t?.close();
  });

  describe('what is recorded', () => {
    it('user changes carry old / new values and the user\'s unit', async () => {
      const { items } = await search(`target=${ids.da}`);
      const created = items.find(e => e.action === 'USER_CREATED');
      expect(created).toMatchObject({ unitId: 'KEB-01', unitName: expect.any(String), oldValues: null, newValues: { name: 'Audit Kebele DA', role: 'DA', adminUnitId: 'KEB-01' } });
      const roleChange = items.find(e => e.action === 'USER_ROLE_CHANGED');
      expect(roleChange).toMatchObject({ unitId: 'KEB-01', oldValues: { role: 'DA' }, newValues: { role: 'KEBELE' } });
      const [deactivated] = (await search(`target=${ids.pcUser}&action=USER_DEACTIVATED`)).items;
      expect(deactivated).toMatchObject({ unitId: 'PC-AUDIT', oldValues: { active: true }, newValues: { active: false }, details: { reason: 'Left the cooperative' } });
    });

    it('role and permission changes carry the permissions before and after', async () => {
      const { items } = await search('target=AUDIT_TEST_ROLE');
      expect(items.find(e => e.action === 'ROLE_CREATED')).toMatchObject({ unitId: null, newValues: { baseRole: 'VIEWER', permissions: ['farmers:read'] } });
      expect(items.find(e => e.action === 'ROLE_UPDATED')).toMatchObject({
        oldValues: { name: 'Audit test role', permissions: ['farmers:read'] },
        newValues: { name: 'Audit test role (renamed)', permissions: ['aggregation:read', 'farmers:read'] },
        details: { permissionsAdded: ['aggregation:read'], permissionsRemoved: [] }
      });
    });

    it('unit changes are recorded in the unit itself', async () => {
      const [updated] = (await search('target=PC-AUDIT&action=UNIT_UPDATED')).items;
      expect(updated).toMatchObject({ unitId: 'PC-AUDIT', oldValues: { name: 'Audit Test Cooperative' }, newValues: { name: 'Audit Test Cooperative Ltd' } });
    });

    it('failed and refused sign-ins are recorded, never with the password', async () => {
      const { items } = await search('action=LOGIN_FAILED');
      expect(items.find(e => e.target === ids.da)).toMatchObject({ userId: ids.da, unitId: 'KEB-01', details: { method: 'PASSWORD', reason: 'WRONG_PASSWORD' } });
      expect(items.find(e => e.target === 'nobody@efmis.test')).toMatchObject({ userId: null, user: 'nobody@efmis.test', role: 'ANONYMOUS', details: { reason: 'UNKNOWN_ACCOUNT' } });
      expect(JSON.stringify(items)).not.toContain('Wrong-Password-1');
      // a deactivated or not-yet-enabled account: union / PC web sign-in is off until MoA decision 2
      const pcLogin = await api('post', `/users/${ids.pcUser}/reactivate`, admin);
      expect(pcLogin.status).toBe(200);
      expect((await t.call('post', '/auth/login').send({ email: 'pc.audit@efmis.test', password: DEMO_PASSWORD })).body.error.code).toBe('LOGIN_DISABLED');
      const [refused] = (await search(`action=LOGIN_FAILED&target=${ids.pcUser}`)).items;
      expect(refused).toMatchObject({ unitId: 'PC-AUDIT', role: 'PC', details: { reason: 'LOGIN_DISABLED' } });
    });

    it('views of farmer and user records are recorded in the record\'s unit', async () => {
      const da = await t.loginAsUser(SEED_USERS.DA_WONJI);
      expect((await api('get', `/farmers/${ADAMA_FARMER}`, da)).status).toBe(200);
      expect((await api('get', `/users/${ids.da}`, admin)).status).toBe(200);
      const views = (await search('action=SENSITIVE_DATA_VIEWED')).items;
      expect(views.find(e => e.target === ADAMA_FARMER)).toMatchObject({ unitId: 'KEB-01', details: { record: 'FARMER' } });
      expect(views.find(e => e.target === ids.da)).toMatchObject({ unitId: 'KEB-01', details: { record: 'USER' } });
    });

    it('the admin user view keeps old / new inside details', async () => {
      const r = await api('get', `/users/${ids.da}/audit`, admin).expect(200);
      expect(r.body.find((a: any) => a.action === 'USER_ROLE_CHANGED').details).toMatchObject({ old: { role: 'DA' }, new: { role: 'KEBELE' } });
    });
  });

  describe('search', () => {
    it('filters by unit with its sub-units, or the unit alone', async () => {
      const woreda = await search('unitId=WOR-OR-ADAMA&pageSize=200');
      const units = new Set(woreda.items.map(e => e.unitId));
      expect([...units]).toEqual(expect.arrayContaining(['KEB-01', 'PC-AUDIT']));
      const subtree: Array<{ id: string }> = await ds.query(`SELECT id FROM admin_units WHERE path <@ (SELECT path FROM admin_units WHERE id = 'WOR-OR-ADAMA')`);
      expect([...units].every(u => subtree.some(s => s.id === u))).toBe(true);
      const alone = await search('unitId=KEB-01&includeSubunits=false&pageSize=200');
      expect(alone.items.every(e => e.unitId === 'KEB-01')).toBe(true);
      expect(alone.total).toBeLessThan((await search('unitId=KEB-01&pageSize=200')).total);
      expect((await api('get', '/audit?unitId=NO-SUCH-UNIT', auditor)).status).toBe(404);
    });

    it('filters by user, several actions, dates and source; paginates newest first', async () => {
      const byUser = await search(`userId=${ids.da}`);
      expect(byUser.items.length).toBeGreaterThan(0);
      expect(byUser.items.every(e => e.userId === ids.da)).toBe(true);
      const actions = await search('action=USER_CREATED,USER_ROLE_CHANGED&pageSize=200');
      expect(new Set(actions.items.map(e => e.action))).toEqual(new Set(['USER_CREATED', 'USER_ROLE_CHANGED']));
      expect((await search(`from=${TODAY}&to=${TODAY}`)).total).toBeGreaterThan(0);
      expect((await search('from=2030-01-01')).total).toBe(0);
      expect((await search('source=USSD')).items.every(e => e.source === 'USSD')).toBe(true);
      const page1 = await search('pageSize=3&page=1');
      const page2 = await search('pageSize=3&page=2');
      expect(page1.items).toHaveLength(3);
      expect(page1.items[2].timestamp >= page2.items[0].timestamp).toBe(true);
      expect(page1.items.map(e => e.id)).not.toContain(page2.items[0].id);
      expect((await api('get', '/audit?from=yesterday', auditor)).status).toBe(422);
    });

    it('lists the action names for the filter', async () => {
      const r = await api('get', '/audit/actions', auditor).expect(200);
      expect(r.body).toEqual(expect.arrayContaining(['USER_CREATED', 'LOGIN_FAILED', 'UNIT_UPDATED']));
    });
  });

  describe('export', () => {
    it('CSV holds the filtered entries with their changes', async () => {
      const r = await api('get', `/audit/export?format=csv&target=${ids.da}`, auditor).expect(200);
      expect(r.headers['content-type']).toMatch(/text\/csv/);
      expect(r.headers['content-disposition']).toMatch(/efmis-audit-.*\.csv/);
      expect(r.text).toContain('USER_ROLE_CHANGED');
      expect(r.text).toContain('Old values');
      expect(r.text).not.toContain('UNIT_UPDATED');
    });

    it('Excel and PDF files are produced', async () => {
      const xlsx = await api('get', '/audit/export?format=xlsx&unitId=WOR-OR-ADAMA', auditor).buffer(true).parse(binary).expect(200);
      expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
      expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
      const pdf = await api('get', '/audit/export?format=pdf&unitId=WOR-OR-ADAMA', auditor).buffer(true).parse(binary).expect(200);
      expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
      expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('every export is itself audited, with its format and filters', async () => {
      const [last] = (await search('action=DATA_EXPORT&target=AUDIT_TRAIL')).items;
      expect(last).toMatchObject({ details: { format: 'pdf', filters: { Unit: 'WOR-OR-ADAMA' } } });
      expect((await search('action=DATA_EXPORT&target=AUDIT_TRAIL')).total).toBe(3);
    });

    it('a result above the limit is refused, not cut', async () => {
      const auditorUser = { id: 'U-AUD-01', name: 'Auditor', role: 'AUDITOR', regionId: null, zoneId: null, woredaId: null, kebeleId: null } as any;
      await expect(t.app.get(AuditService).forExport(auditorUser, {}, 1)).rejects.toMatchObject({ status: 422 });
      expect((await api('get', '/audit/export?format=doc', auditor)).status).toBe(422);
    });
  });

  describe('dashboard', () => {
    it('counts activity, privileged changes and failed sign-ins for the period', async () => {
      const r = await api('get', '/audit/dashboard', auditor).expect(200);
      const d = r.body;
      expect(d.to).toBe(TODAY);
      expect(d.totals.entries).toBeGreaterThan(10);
      expect(d.totals.failedSignIns).toBeGreaterThanOrEqual(3);
      expect(d.totals.privileged).toBeGreaterThanOrEqual(7);
      expect(d.totals.exports).toBeGreaterThanOrEqual(3);
      expect(d.byDay.find((x: any) => x.day === TODAY)).toMatchObject({ total: expect.any(Number), privileged: expect.any(Number), failedSignIns: expect.any(Number) });
      expect(d.byAction.length).toBeGreaterThan(3);
      expect(d.recentPrivileged.map((e: any) => e.action)).toEqual(expect.arrayContaining(['ROLE_UPDATED']));
      expect(d.failedSignInAccounts.map((a: any) => a.account)).toEqual(expect.arrayContaining([ids.da, 'nobody@efmis.test']));
      const future = (await api('get', '/audit/dashboard?from=2030-01-01&to=2030-01-31', auditor).expect(200)).body;
      expect(future.totals.entries).toBe(0);
    });
  });

  describe('access', () => {
    it('only audit:read may search, export or open the dashboard', async () => {
      const kebele = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
      for (const url of ['/audit', '/audit/export', '/audit/dashboard', '/audit/actions', '/audit/verify']) {
        expect((await api('get', url, kebele)).status).toBe(403);
      }
      expect((await api('get', '/audit', admin)).status).toBe(200);
      expect((await api('get', '/audit', await t.loginAs('MOA'))).status).toBe(200);
    });
  });

  describe('hash chain', () => {
    it('verifies across entries written before and after the unit / old / new columns', async () => {
      // An entry as written before Stage D (hash_version 1: the new columns are not hashed), then a new one after it.
      const [head] = await ds.query(`SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1`);
      const legacy = {
        id: 'AUD-LEGACY-1', timestamp: '2026-09-30 10:00:00', userId: 'U-ADM-01', userName: 'System Administrator', role: 'ADMIN',
        action: 'USER_UPDATED', target: ids.da, details: JSON.stringify({ old: { title: 'A' }, new: { title: 'B' }, note: 'legacy' }), source: 'API', ip: null
      };
      const v1 = [legacy.id, legacy.timestamp, legacy.userId, legacy.userName, legacy.role, legacy.action, legacy.target, legacy.details, legacy.source, legacy.ip, head.hash];
      await ds.query(
        `INSERT INTO audit_log (id, timestamp, user_id, user_name, role, action, target, details, source, ip, prev_hash, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [...v1, 'sha256:' + sha256(JSON.stringify(v1))]
      );
      await t.app.get(AuditService).record({ id: 'U-ADM-01', name: 'System Administrator', role: 'ADMIN' }, 'USER_UPDATED', ids.da, { old: { title: 'B' }, new: { title: 'C' } }, { unitId: 'KEB-01' });
      expect((await api('get', '/audit/verify', auditor).expect(200)).body.valid).toBe(true);
      // the legacy entry is shown like a new one
      const shown = (await search(`target=${ids.da}&action=USER_UPDATED`)).items.find(e => e.id === 'AUD-LEGACY-1');
      expect(shown).toMatchObject({ oldValues: { title: 'A' }, newValues: { title: 'B' }, details: { note: 'legacy' }, unitId: null });
    });

    it('detects a change to the unit or the old / new values of a new entry', async () => {
      const [last] = await ds.query(`SELECT seq, unit_id FROM audit_log WHERE hash_version = 2 AND unit_id IS NOT NULL ORDER BY seq DESC LIMIT 1`);
      // Simulates direct tampering by a database superuser (the application role cannot: the trigger blocks it).
      await ds.query(`ALTER TABLE audit_log DISABLE TRIGGER audit_log_immutable`);
      try {
        await ds.query(`UPDATE audit_log SET unit_id = 'KEB-04' WHERE seq = $1`, [last.seq]);
        expect((await api('get', '/audit/verify', auditor)).body).toMatchObject({ valid: false, reason: 'hash mismatch (entry altered)' });
        await ds.query(`UPDATE audit_log SET unit_id = $2 WHERE seq = $1`, [last.seq, last.unit_id]);
      } finally {
        await ds.query(`ALTER TABLE audit_log ENABLE TRIGGER audit_log_immutable`);
      }
      expect((await api('get', '/audit/verify', auditor)).body.valid).toBe(true);
      await expect(ds.query(`UPDATE audit_log SET old_values = NULL WHERE seq = $1`, [last.seq])).rejects.toThrow(/immutable/);
    });
  });
});
