// Phase 2: the farmer registry (REQ-1.1-001, -003, -004; REQ-1.5-003).
// Stage A: a farmer is one identity with one or more farms, placed on the unit tree — farms migration, farm add / edit
// / remove with their rules, kebeles under a special woreda, list filters.
// Stage B: identity and land checks — look-up, every Fayda / NRLAIS / ATI outcome at registration, the verification
// log. The simulated registries' fixed answers are listed in src/modules/external/connectors/simulated.ts.
// Stage C: documents — consent, file checks (type, resolution, light, focus), replacement, removal, withdrawal of
// consent and deletion after retention, the re-hash of existing documents.
// Stage D: re-verification when the registries are back, changes reported by Fayda as proposals to accept or reject,
// the list of farmers needing follow-up, the reconciliation report and its exports.
// Wrong-unit cases for the same endpoints are in scope.e2e-spec.ts.
import { createHash } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { RegistryConfig } from '../src/config/configuration';
import { rehashFarmerDocuments } from '../src/database/documents-rehash';
import { FarmerDocumentsService } from '../src/modules/farmers/documents.service';
import { CONSENT_TEXT_VERSION, QUALITY_MESSAGES } from '../src/modules/farmers/document-checks';
import { StorageService } from '../src/modules/storage/storage.service';
import { blurred, flat, pdf, photo } from './helpers/images';
import { FAYDA_MESSAGES } from '../src/modules/external/connectors/types';
import { simulatedCitizen } from '../src/modules/external/connectors/simulated';
import { ATI_MESSAGES, LAND_MESSAGES, NO_FAYDA_MESSAGE } from '../src/modules/farmers/verification-rules';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

describe('Farmer registry: farmers & farms (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let admin: string;
  let da: string;
  let adama: string;
  let oromia: string;

  const api = (method: 'get' | 'post' | 'patch' | 'delete', url: string, token = da) => t.call(method, url, token);
  const lastAudit = async (action: string, target: string) => {
    const [r] = await ds.query(`SELECT details, old_values, new_values, unit_id FROM audit_log WHERE action = $1 AND target = $2 ORDER BY seq DESC LIMIT 1`, [action, target]);
    const parse = (v: string | null) => (v ? JSON.parse(v) : null);
    return { details: parse(r.details), old: parse(r.old_values), new: parse(r.new_values), unitId: r.unit_id };
  };
  const newFarmer = (n: number, extra: Record<string, unknown> = {}) => ({
    firstName: 'Tolosa', lastName: `Farm${n}`, phone: '0911556677', landCertNumber: `NRLAIS-OR-AD-6${String(n).padStart(4, '0')}-2026`,
    farmSizeHa: 1.25, landTenure: 'Owner', reqNpsb: 2.5, reqUrea: 3, consent: true, ...extra
  });

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    admin = await t.loginAs('ADMIN');
    da = await t.loginAsUser(SEED_USERS.DA_WONJI);
    adama = await t.loginAsUser(SEED_USERS.ADAMA_WOREDA);
    oromia = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
  });

  afterAll(async () => {
    await t?.close();
  });

  describe('migration', () => {
    it('moves land to farms and back without loss (the Phase 2 migrations down + up on the seeded registry)', async () => {
      const snapshot = () => ds.query(
        `SELECT p.id, p.farmer_id, p.land_cert_number, p.land_cert_status, p.size_ha, p.tenure, p.irrigation, p.irrigation_type,
                p.irrigation_detail, p.crops, p.active, f.admin_unit_id, f.ati_status
           FROM farms p JOIN farmers f ON f.id = p.farmer_id ORDER BY p.id`
      );
      const before = await snapshot();
      expect(before.length).toBeGreaterThan(0);
      expect(before.find((r: any) => r.id === 'PLOT-2026-04821')).toMatchObject({
        size_ha: '3.75', irrigation: true, irrigation_type: 'River', irrigation_detail: 'Awash River Basin Canal', admin_unit_id: 'KEB-01'
      });

      // undo every migration back to and including the first of Phase 2 (FarmerFarms)
      for (;;) {
        const [last] = await ds.query(`SELECT name FROM typeorm_migrations ORDER BY timestamp DESC LIMIT 1`);
        await ds.undoLastMigration({ transaction: 'all' });
        if (last.name === 'FarmerFarms1793300000800') break;
      }
      const [legacy] = await ds.query(`SELECT land_cert_number, farm_size_ha, irrigation_access FROM farmers WHERE id = 'FARM-2026-04823'`);
      expect(legacy).toMatchObject({ land_cert_number: 'NRLAIS-OR-LU-38291-2025', farm_size_ha: 5.2, irrigation_access: 'Yes (Koka Dam Pump)' });

      await ds.runMigrations({ transaction: 'all' });
      expect(await snapshot()).toEqual(before);
    });
  });

  describe('farmer with farms', () => {
    let id: string;

    it('registers a farmer with a first farm (exact size, irrigation classified, kebele from the unit tree)', async () => {
      const r = await api('post', '/farmers').send(newFarmer(1, { farmSizeHa: 1.256, irrigationAccess: true, irrigationType: 'River / Canal', gps: { lat: 8.512345, lng: 39.271234 } }));
      expect(r.status).toBe(201);
      id = r.body.id;
      expect(r.body).toMatchObject({ adminUnitId: 'KEB-01', kebeleId: 'KEB-01', woredaId: 'WOR-OR-ADAMA', zoneId: 'ZONE-OR-ESHEWA', regionId: 'REG-OROMIA' });
      expect(r.body.farms).toEqual([
        expect.objectContaining({
          id: expect.stringMatching(/^PLOT-\d{4}-\d{5}$/), sizeHa: 1.26, irrigation: true, irrigationType: 'River', irrigationDetail: 'River / Canal',
          gps: { lat: 8.512345, lng: 39.271234 }, version: 1
        })
      ]);
      expect(r.body).toMatchObject({ farmSizeHa: 1.26, landTenure: 'Owner', irrigationAccess: 'Yes (River / Canal)' });
      expect(r.body.demands.find((d: any) => d.type === 'NPSB').recommendedQtl).toBe(1.26); // 1.26 ha × Oromia NSIS 1.0 qtl/ha
      expect(await lastAudit('FARMER_REGISTERED', id)).toMatchObject({ unitId: 'KEB-01', new: { farms: [expect.objectContaining({ sizeHa: 1.26 })] } });
    });

    it('adds a second farm: total area drives the recommendation, back to kebele review, audited', async () => {
      const r = await api('post', `/farmers/${id}/farms`).send({ landCertNumber: 'NRLAIS-OR-AD-70001-2026', sizeHa: 0.74, tenure: 'Tenant', irrigation: true, irrigationType: 'Well', crops: ['Maize'] });
      expect(r.status).toBe(201);
      expect(r.body.farms).toHaveLength(2);
      expect(r.body.farmSizeHa).toBe(2);
      expect(r.body.demands.find((d: any) => d.type === 'NPSB').recommendedQtl).toBe(2); // 2 ha × 1.0
      expect(r.body.approvalLevel).toBe('Pending Kebele Review');
      const added = r.body.farms.find((f: any) => f.landCertNumber === 'NRLAIS-OR-AD-70001-2026');
      expect(added).toMatchObject({ landCertVerified: true, tenure: 'Tenant', irrigationType: 'Well' });
      expect(await lastAudit('FARM_ADDED', id)).toMatchObject({ unitId: 'KEB-01', new: { id: added.id, sizeHa: 0.74 } });
    });

    it('refuses a land certificate already held by an active farm, and a total above the region maximum', async () => {
      const dup = await api('post', `/farmers/${id}/farms`).send({ landCertNumber: 'NRLAIS-OR-AD-88492-2024', sizeHa: 1 });
      expect(dup.status).toBe(409);
      const tooBig = await api('post', `/farmers/${id}/farms`).send({ landCertNumber: 'NRLAIS-OR-AD-70002-2026', sizeHa: 48.5 });
      expect(tooBig.status).toBe(422);
      expect(JSON.stringify(tooBig.body)).toMatch(/at most 50 ha in total/);
      const zero = await api('post', `/farmers/${id}/farms`).send({ landCertNumber: 'NRLAIS-OR-AD-70003-2026', sizeHa: 0 });
      expect(zero.status).toBe(422);
    });

    it('edits a farm with its version; old and new values are audited', async () => {
      const farmer = (await api('get', `/farmers/${id}`)).body;
      const farm = farmer.farms.find((f: any) => f.landCertNumber === 'NRLAIS-OR-AD-70001-2026');
      const stale = await api('patch', `/farmers/${id}/farms/${farm.id}`).send({ sizeHa: 1, version: farm.version + 1 });
      expect(stale.status).toBe(409);
      const r = await api('patch', `/farmers/${id}/farms/${farm.id}`).send({ sizeHa: 1.74, irrigation: false, version: farm.version });
      expect(r.status).toBe(200);
      expect(r.body.farmSizeHa).toBe(3);
      expect(r.body.farms.find((f: any) => f.id === farm.id)).toMatchObject({ sizeHa: 1.74, irrigation: false, irrigationType: null, version: farm.version + 1 });
      expect(r.body.demands.find((d: any) => d.type === 'UREA').recommendedQtl).toBe(3.6); // 3 ha × Oromia NSIS 1.2 qtl/ha
      expect(await lastAudit('FARM_UPDATED', id)).toMatchObject({ old: { sizeHa: 0.74, irrigation: true }, new: { sizeHa: 1.74, irrigation: false } });
    });

    it('the single-farm fields of the farmer edit are refused once there are several farms', async () => {
      const r = await api('patch', `/farmers/${id}`).send({ farmSizeHa: 2 });
      expect(r.status).toBe(422);
      expect(JSON.stringify(r.body)).toMatch(/several farms/);
      expect((await api('patch', `/farmers/${id}`).send({ phoneSecondary: '0711223344' })).status).toBe(200);
    });

    it('removes a farm (reason required, at least one kept); its land certificate is free again', async () => {
      const farmer = (await api('get', `/farmers/${id}`)).body;
      const second = farmer.farms.find((f: any) => f.landCertNumber === 'NRLAIS-OR-AD-70001-2026');
      expect((await api('delete', `/farmers/${id}/farms/${second.id}`).send({})).status).toBe(422);
      const r = await api('delete', `/farmers/${id}/farms/${second.id}`).send({ reason: 'Plot returned to the kebele' });
      expect(r.status).toBe(200);
      expect(r.body.farms).toHaveLength(1);
      expect(r.body.farmSizeHa).toBe(1.26);
      expect(await lastAudit('FARM_REMOVED', id)).toMatchObject({ details: { reason: 'Plot returned to the kebele' }, old: expect.objectContaining({ id: second.id }) });

      const last = await api('delete', `/farmers/${id}/farms/${r.body.farms[0].id}`).send({ reason: 'Remove the last one' });
      expect(last.status).toBe(422);

      const reuse = await api('post', '/farmers').send(newFarmer(2, { landCertNumber: 'NRLAIS-OR-AD-70001-2026' }));
      expect(reuse.status).toBe(201);
    });

    it('farms of a record past kebele review cannot change', async () => {
      // FARM-2026-04821 is "Woreda Approved" in the seed
      const r = await api('post', '/farmers/FARM-2026-04821/farms').send({ landCertNumber: 'NRLAIS-OR-AD-70004-2026', sizeHa: 1 });
      expect(r.status).toBe(409);
      expect((await api('patch', '/farmers/FARM-2026-04821/farms/PLOT-2026-04821').send({ sizeHa: 2 })).status).toBe(409);
    });

    it('deleting a farmer frees the land certificates of their farms', async () => {
      const r = await api('post', '/farmers').send(newFarmer(3));
      expect(r.status).toBe(201);
      expect((await t.call('delete', `/farmers/${r.body.id}`, admin).send({ reason: 'Registered twice' })).status).toBe(200);
      expect((await api('post', '/farmers').send(newFarmer(3, { lastName: 'Again' }))).status).toBe(201);
    });
  });

  describe('kebeles anywhere on the unit tree', () => {
    it('a kebele under a special woreda holds farmers (no zone); scope follows the unit tree', async () => {
      const spw = await t.call('post', '/v1/admin-units', admin).send({ type: 'SPECIAL_WOREDA', parentId: 'REG-OROMIA', code: 'FTS', name: 'Fentale Special Woreda' });
      expect(spw.status).toBe(201);
      const keb = await t.call('post', '/v1/admin-units', admin).send({ type: 'KEBELE', parentId: spw.body.id, code: 'FTS01', name: 'Haro Adi' });
      expect(keb.status).toBe(201);

      const r = await t.call('post', '/farmers', admin).send(newFarmer(4, { kebeleId: keb.body.id }));
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        adminUnitId: keb.body.id, kebele: 'Haro Adi', woredaId: spw.body.id, woreda: 'Fentale Special Woreda', zoneId: null, zone: null,
        regionId: 'REG-OROMIA', region: 'Oromia Region'
      });
      expect((await t.call('get', `/farmers/${r.body.id}`, oromia)).status).toBe(200);
      expect((await t.call('get', `/farmers/${r.body.id}`, adama)).status).toBe(403);
      expect((await t.call('get', `/farmers?unitId=${spw.body.id}`, oromia)).body.map((f: any) => f.id)).toEqual([r.body.id]);
    });

    it('a deactivated kebele takes no new farmers', async () => {
      const keb = await t.call('post', '/v1/admin-units', admin).send({ type: 'KEBELE', parentId: 'WOR-OR-ADAMA', code: 'CLOSED1', name: 'Closed Kebele' });
      expect((await t.call('post', `/v1/admin-units/${keb.body.id}/deactivate`, admin).send({ reason: 'Merged' })).status).toBeLessThan(300);
      expect((await t.call('post', '/farmers', admin).send(newFarmer(5, { kebeleId: keb.body.id }))).status).toBe(422);
    });
  });

  describe('identity and land checks', () => {
    let n = 100;
    /** A registration whose name and gender match what (simulated) Fayda holds for the ID. */
    const withFayda = (faydaId: string, extra: Record<string, unknown> = {}) => {
      const c = simulatedCitizen(faydaId);
      return newFarmer(++n, { faydaId, firstName: c.firstName, gender: c.gender ?? undefined, ...extra });
    };
    const logOf = (farmerId: string) =>
      ds.query(`SELECT kind, result, source FROM farmer_verifications WHERE farmer_id = $1 ORDER BY id`, [farmerId]);

    it('look-up pre-fills from Fayda, NRLAIS and ATI and names farmers EFMIS already holds', async () => {
      const r = await api('post', '/farmers/lookup').send({ faydaId: 'fan-1234-5678-9012', landCertNumber: 'NRLAIS-OR-AD-81001-2026' });
      expect(r.status).toBe(200);
      const c = simulatedCitizen('FAN-1234-5678-9012');
      expect(r.body.fayda).toMatchObject({ status: 'VERIFIED', message: null, missing: [], record: { firstName: c.firstName, gender: c.gender, dateOfBirth: c.dateOfBirth } });
      expect(r.body.fayda.record.ageGroup).toMatch(/^\d{2}-\d{2}$|^65\+$/);
      expect(r.body.fayda.record).not.toHaveProperty('placeOfBirth'); // data minimisation
      expect(r.body.land).toMatchObject({ status: 'VERIFIED', registeredAreaHa: expect.any(Number) });
      expect(r.body.ati).toEqual({ status: 'NO_MATCH', message: null, record: null });
      expect(r.body.duplicates).toEqual({ byFaydaId: null, byLandCertificate: null, byAti: null });

      const known = await api('post', '/farmers/lookup').send({ faydaId: 'FAN-9482-1049-3821', landCertNumber: 'NRLAIS-OR-LU-38291-2025' });
      expect(known.body.duplicates.byFaydaId).toEqual({ id: 'FARM-2026-04821', name: 'Girma Wolde Aragaw', kebele: 'Wonji Gefersa', inScope: true });
      expect(known.body.duplicates.byLandCertificate).toMatchObject({ id: 'FARM-2026-04823', inScope: false }); // Lume woreda
    });

    it('look-up answers: invalid, unavailable, partial, not in NRLAIS, ATI elsewhere / here / unavailable', async () => {
      const look = async (body: Record<string, string>) => (await api('post', '/farmers/lookup').send(body)).body;
      expect((await look({ faydaId: 'FAN-12-34' })).fayda).toEqual({ status: 'INVALID', message: FAYDA_MESSAGES.INVALID, record: null, missing: [] });
      expect((await look({ faydaId: 'FAN-12-34' })).ati).toBeNull();
      expect((await look({ faydaId: 'FAN-1111-2222-5030' })).fayda).toMatchObject({ status: 'UNAVAILABLE', message: FAYDA_MESSAGES.UNAVAILABLE });
      expect((await look({ faydaId: 'FAN-1111-2222-9999' })).fayda).toMatchObject({ status: 'PARTIAL', message: FAYDA_MESSAGES.PARTIAL, missing: ['gender', 'dateOfBirth', 'nationalIdNumber'] });
      expect((await look({ landCertNumber: 'LAND-12345' })).land).toEqual({ status: 'NOT_FOUND', message: LAND_MESSAGES.NOT_FOUND, registeredAreaHa: null });
      expect((await look({ landCertNumber: 'NRLAIS-OR-AD-50300-2026' })).land).toMatchObject({ status: 'UNAVAILABLE', message: LAND_MESSAGES.UNAVAILABLE });
      expect((await look({ faydaId: 'FAN-1111-2222-7777' })).ati).toMatchObject({ status: 'REGISTERED_ELSEWHERE', message: ATI_MESSAGES.ELSEWHERE, record: { kebele: 'Kurt Bahir' } });
      expect((await look({ faydaId: 'FAN-1111-2222-5555' })).ati).toMatchObject({ status: 'MATCH', record: { kebeleId: 'KEB-01' } });
      expect((await look({ faydaId: 'FAN-1111-2222-5031' })).ati).toMatchObject({ status: 'UNAVAILABLE', message: ATI_MESSAGES.UNAVAILABLE });
    });

    it('registers a farmer verified in Fayda, NRLAIS and ATI; the three checks are logged against the farmer', async () => {
      const r = await api('post', '/farmers').send(withFayda('FAN-2222-3333-4444'));
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ faydaStatus: 'VERIFIED_ACTIVE', atiStatus: 'NOT_FOUND', atiFarmerId: null, landCertVerified: true, warnings: [] });
      expect(r.body.farms[0].landCertStatus).toBe('VERIFIED');
      expect(r.body.nationalIdNumber).toBe(simulatedCitizen('FAN-2222-3333-4444').nationalIdNumber);
      expect(await logOf(r.body.id)).toEqual([
        { kind: 'FAYDA', result: 'VERIFIED', source: 'SIMULATED' },
        { kind: 'NRLAIS', result: 'VERIFIED', source: 'SIMULATED' },
        { kind: 'ATI', result: 'NO_MATCH', source: 'SIMULATED' }
      ]);
    });

    it('refuses an unknown or malformed Fayda ID, and a name or gender that differs from Fayda (each attempt logged)', async () => {
      const unknown = await api('post', '/farmers').send(withFayda('FAN-2222-3333-0000'));
      expect(unknown.status).toBe(422);
      expect(unknown.body.error).toMatchObject({ message: FAYDA_MESSAGES.INVALID, details: [{ field: 'faydaId' }] });

      const c = simulatedCitizen('FAN-2222-3333-4445');
      const wrong = await api('post', '/farmers').send(withFayda('FAN-2222-3333-4445', { firstName: `${c.firstName}x`, gender: c.gender === 'Male' ? 'Female' : 'Male' }));
      expect(wrong.status).toBe(422);
      expect(wrong.body.error.message).toBe(FAYDA_MESSAGES.MISMATCH);
      expect(wrong.body.error.details.map((d: any) => d.field)).toEqual(['firstName', 'gender']);
      const [log] = await ds.query(`SELECT result, reason, farmer_id FROM farmer_verifications WHERE subject = 'FAN-2222-3333-4445' ORDER BY id DESC LIMIT 1`);
      expect(log).toEqual({ result: 'MISMATCH', reason: 'fields: firstName, gender', farmer_id: null });
    });

    it('Fayda unavailable or partial: registered, flagged, with the spec message as a warning', async () => {
      const down = await api('post', '/farmers').send(newFarmer(++n, { faydaId: 'FAN-2222-3333-5030' }));
      expect(down.status).toBe(201);
      expect(down.body.faydaStatus).toBe('FAYDA_VERIFICATION_PENDING');
      expect(down.body.warnings).toEqual([FAYDA_MESSAGES.UNAVAILABLE]);
      expect(down.body.qualityFlags.map((f: any) => f.code)).toContain('FAYDA_PENDING');

      const partial = await api('post', '/farmers').send(withFayda('FAN-2222-3333-9999', { gender: 'Female' }));
      expect(partial.status).toBe(201);
      expect(partial.body).toMatchObject({ faydaStatus: 'VERIFIED_ACTIVE', gender: 'Female', warnings: [FAYDA_MESSAGES.PARTIAL] });

      const none = await api('post', '/farmers').send(newFarmer(++n));
      expect(none.body.warnings).toEqual([NO_FAYDA_MESSAGE]);
    });

    it('NRLAIS: an unknown certificate is refused; unavailable registers the farm as pending', async () => {
      const unknown = await api('post', '/farmers').send(newFarmer(++n, { landCertNumber: 'LAND-12345' }));
      expect(unknown.status).toBe(422);
      expect(unknown.body.error).toMatchObject({ message: LAND_MESSAGES.NOT_FOUND, details: [{ field: 'landCertNumber' }] });

      const down = await api('post', '/farmers').send(newFarmer(++n, { landCertNumber: 'NRLAIS-OR-AD-50300-2026' }));
      expect(down.status).toBe(201);
      expect(down.body.farms[0].landCertStatus).toBe('PENDING');
      expect(down.body.landCertVerified).toBe(false);
      expect(down.body.warnings).toContain(LAND_MESSAGES.UNAVAILABLE);

      const farm = await api('post', `/farmers/${down.body.id}/farms`).send({ landCertNumber: 'LAND-67890', sizeHa: 1 });
      expect(farm.status).toBe(422);
    });

    it('ATI: registered in another kebele is refused with the record; the same farmer here is linked once', async () => {
      const elsewhere = await api('post', '/farmers').send(withFayda('FAN-2222-3333-7777'));
      expect(elsewhere.status).toBe(409);
      expect(elsewhere.body.error).toMatchObject({ message: ATI_MESSAGES.ELSEWHERE, details: { atiRecord: { kebele: 'Kurt Bahir', status: 'ACTIVE' } } });

      const here = await api('post', '/farmers').send(withFayda('FAN-2222-3333-5555'));
      expect(here.status).toBe(201);
      expect(here.body).toMatchObject({ atiStatus: 'LINKED', atiFarmerId: expect.stringMatching(/^ATI-\d{7}$/) });

      // another farmer already holding that ATI record (e.g. linked by hand) blocks a second link
      const other = await api('post', '/farmers').send(withFayda('FAN-2222-3334-5555'));
      expect(other.status).toBe(201);
      const atiId = (await api('post', '/farmers/lookup').send({ faydaId: 'FAN-2222-3335-5555' })).body.ati.record.atiFarmerId;
      await ds.query(`UPDATE farmers SET ati_farmer_id = $1 WHERE id = $2`, [atiId, other.body.id]);
      const twice = await api('post', '/farmers').send(withFayda('FAN-2222-3335-5555'));
      expect(twice.status).toBe(409);
      expect(twice.body.error).toMatchObject({ message: ATI_MESSAGES.LINKED, details: { existingFarmer: { id: other.body.id, inScope: true } } });

      const down = await api('post', '/farmers').send(withFayda('FAN-2222-3333-5031'));
      expect(down.status).toBe(201);
      expect(down.body.atiStatus).toBe('PENDING');
      expect(down.body.warnings).toEqual([ATI_MESSAGES.UNAVAILABLE]);
    });

    it('a duplicate Fayda ID or land certificate names the farmer who holds it', async () => {
      const fayda = await api('post', '/farmers').send(withFayda('FAN-9482-1049-3821'));
      expect(fayda.status).toBe(409);
      expect(fayda.body.error).toMatchObject({ message: FAYDA_MESSAGES.DUPLICATE, details: { field: 'faydaId', existingFarmer: { id: 'FARM-2026-04821', inScope: true } } });
      const cert = await api('post', '/farmers').send(newFarmer(++n, { landCertNumber: 'NRLAIS-OR-LU-38291-2025' }));
      expect(cert.status).toBe(409);
      expect(cert.body.error.details.existingFarmer).toMatchObject({ id: 'FARM-2026-04823', inScope: false });
    });
  });

  describe('documents and consent', () => {
    let n = 300;
    let farmerId: string;
    let other: string;
    const upload = (id: string, file: Buffer, fields: Record<string, string> = {}, name = 'doc.jpg', type = 'image/jpeg') => {
      let r = t.call('post', `/farmers/${id}/documents`, da);
      for (const [k, v] of Object.entries({ docType: 'PHOTO', consent: 'true', ...fields })) r = r.field(k, v);
      return r.attach('file', file, { filename: name, contentType: type });
    };
    const list = async (id: string) => (await api('get', `/farmers/${id}/documents`)).body as Array<{ id: string; docType: string; status: string; replacedBy: string | null; farmId: string | null }>;

    beforeAll(async () => {
      farmerId = (await api('post', '/farmers').send(newFarmer(++n))).body.id;
      other = (await api('post', '/farmers').send(newFarmer(++n))).body.id;
    });

    it('stores a photo with the farmer’s consent: byte hash, 10-year retention, the photo on the record', async () => {
      const file = await photo();
      const r = await upload(farmerId, file);
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        docType: 'PHOTO', mimeType: 'image/jpeg', status: 'ACTIVE', consentTextVersion: CONSENT_TEXT_VERSION, consentAt: expect.any(String),
        sha256: createHash('sha256').update(file).digest('hex')
      });
      const [row] = await ds.query(`SELECT consent_by, version_id, extract(year from retain_until) - extract(year from created_at) AS years FROM farmer_documents WHERE id = $1`, [r.body.id]);
      expect(row).toMatchObject({ consent_by: 'U-DA-01', version_id: expect.any(String) });
      expect(Number(row.years)).toBe(10);
      expect((await api('get', `/farmers/${farmerId}`)).body.photoUrl).toBe(`/api/farmers/${farmerId}/documents/${r.body.id}/file`);
    });

    it('refuses a file without consent, of the wrong kind, too small, too dark, too bright or blurry — with the reason', async () => {
      const noConsent = await upload(farmerId, await photo(), { consent: 'false' });
      expect(noConsent.status).toBe(422);
      expect(noConsent.body.error.details[0].field).toBe('consent');

      const fake = await upload(farmerId, Buffer.from('GIF89a not really an image'));
      expect(fake.status).toBe(415);

      const code = async (file: Buffer, fields: Record<string, string> = {}, type = 'image/jpeg') => {
        const r = await upload(farmerId, file, fields, 'x', type);
        expect(r.status).toBe(422);
        return { codes: r.body.error.details.map((d: any) => d.code), message: r.body.error.message };
      };
      expect(await code(await photo(400, 300))).toEqual({ codes: ['TOO_SMALL'], message: QUALITY_MESSAGES.TOO_SMALL });
      expect((await code(await flat(8))).codes).toEqual(['TOO_DARK']);
      expect((await code(await flat(250))).codes).toEqual(['TOO_BRIGHT']);
      expect((await code(await blurred())).codes).toEqual(['BLURRY']);
      expect((await code(pdf(), { docType: 'PHOTO' }, 'application/pdf')).codes).toEqual(['PDF_NOT_ALLOWED']);
      expect(await ds.query(`SELECT 1 FROM farmer_documents WHERE farmer_id = $1 AND status = 'ACTIVE' AND doc_type <> 'PHOTO'`, [farmerId])).toEqual([]);
    });

    it('a land certificate may be a PDF and belongs to a farm (to be named when the farmer has several)', async () => {
      const one = await upload(farmerId, pdf(), { docType: 'LAND_CERTIFICATE' }, 'cert.pdf', 'application/pdf');
      expect(one.status).toBe(201);
      expect(one.body).toMatchObject({ mimeType: 'application/pdf', farmId: (await api('get', `/farmers/${farmerId}`)).body.farms[0].id });

      const added = await api('post', `/farmers/${farmerId}/farms`).send({ landCertNumber: `NRLAIS-OR-AD-7${n}0-2026`, sizeHa: 0.5 });
      const second = added.body.farms.find((f: any) => f.landCertNumber.startsWith('NRLAIS-OR-AD-7')).id;
      const unnamed = await upload(farmerId, await photo(), { docType: 'LAND_CERTIFICATE' });
      expect(unnamed.status).toBe(422);
      expect(unnamed.body.error.details[0].field).toBe('farmId');
      const foreign = await upload(farmerId, await photo(), { docType: 'LAND_CERTIFICATE', farmId: 'PLOT-2026-04821' });
      expect(foreign.status).toBe(422);
      const named = await upload(farmerId, await photo(), { docType: 'LAND_CERTIFICATE', farmId: second });
      expect(named.status).toBe(201);
      // one certificate per farm: the first farm's PDF stays active
      expect((await list(farmerId)).filter(d => d.docType === 'LAND_CERTIFICATE' && d.status === 'ACTIVE')).toHaveLength(2);
    });

    it('a newer photo replaces the earlier one (kept as history); the replaced file may be stored again later', async () => {
      const first = (await list(farmerId)).find(d => d.docType === 'PHOTO' && d.status === 'ACTIVE')!;
      const newer = await upload(farmerId, await photo());
      expect(newer.status).toBe(201);
      const docs = await list(farmerId);
      expect(docs.find(d => d.id === first.id)).toMatchObject({ status: 'REPLACED', replacedBy: newer.body.id });
      expect(docs.filter(d => d.docType === 'PHOTO' && d.status === 'ACTIVE').map(d => d.id)).toEqual([newer.body.id]);
      expect(await lastAudit('FARMER_DOCUMENT_UPLOADED', farmerId)).toMatchObject({ details: { documentId: newer.body.id, replaced: first.id } });
      // the replaced version can still be opened
      expect((await api('get', `/farmers/${farmerId}/documents/${first.id}/file`)).status).toBe(200);
    });

    it('the same file may be stored again, for this farmer and for another farmer', async () => {
      const file = await photo();
      expect((await upload(farmerId, file, { docType: 'KEBELE_ID' })).status).toBe(201);
      expect((await upload(farmerId, file, { docType: 'KEBELE_ID' })).status).toBe(201);
      expect((await upload(other, file, { docType: 'KEBELE_ID' })).status).toBe(201);
    });

    it('one document can be removed with a reason; the others stay', async () => {
      const kebeleId = (await list(other)).find(d => d.docType === 'KEBELE_ID' && d.status === 'ACTIVE')!;
      const r = await api('post', `/farmers/${other}/documents/${kebeleId.id}/remove`).send({ reason: 'Wrong photo taken' });
      expect(r.status).toBe(200);
      expect((await list(other)).some(d => d.id === kebeleId.id)).toBe(false);
      expect((await api('get', `/farmers/${other}/documents/${kebeleId.id}/file`)).status).toBe(404);
      expect(await lastAudit('FARMER_DOCUMENT_REMOVED', other)).toMatchObject({ details: { documentId: kebeleId.id, reason: 'Wrong photo taken' } });
    });

    it('withdrawing consent hides every document at once; files are deleted only when retention ends', async () => {
      const before = (await list(farmerId)).filter(d => d.status === 'ACTIVE').map(d => d.id);
      expect(before.length).toBeGreaterThan(0);
      expect((await api('post', `/farmers/${farmerId}/consent/withdraw`).send({})).status).toBe(422);
      const r = await api('post', `/farmers/${farmerId}/consent/withdraw`).send({ reason: 'Farmer asked to remove the copies' });
      expect(r.status).toBe(200);
      expect(r.body.withdrawn.sort()).toEqual(before.sort());
      expect((await list(farmerId)).filter(d => d.status === 'ACTIVE')).toEqual([]);
      expect((await api('get', `/farmers/${farmerId}/documents/${before[0]}/file`)).status).toBe(404);
      const f = (await api('get', `/farmers/${farmerId}`)).body;
      expect(f.photoUrl).toBeNull();
      expect(await lastAudit('FARMER_CONSENT_WITHDRAWN', farmerId)).toMatchObject({ details: { reason: 'Farmer asked to remove the copies' }, new: { consentGiven: false } });

      const docs = t.app.get(FarmerDocumentsService);
      const storage = t.app.get(StorageService);
      await storage.applyPendingRetention();
      // nothing is due while the retention runs
      expect(await docs.purgeWithdrawn()).toEqual({ deleted: 0, failed: 0 });
      // write-once is never bypassed: even when the date has passed in EFMIS, a version still locked in storage stays
      await ds.query(`UPDATE farmer_documents SET retain_until = now() - interval '1 day' WHERE id = $1`, [before[0]]);
      expect(await docs.purgeWithdrawn()).toEqual({ deleted: 0, failed: 1 });
      // once storage allows it, the file is deleted and the document marked DELETED (audited)
      const spy = jest.spyOn(storage, 'deleteAllVersions').mockResolvedValue(1);
      try {
        expect(await docs.purgeWithdrawn()).toEqual({ deleted: 1, failed: 0 });
      } finally {
        spy.mockRestore();
      }
      const [row] = await ds.query(`SELECT status FROM farmer_documents WHERE id = $1`, [before[0]]);
      expect(row.status).toBe('DELETED');
      expect(await lastAudit('FARMER_DOCUMENT_DELETED', farmerId)).toMatchObject({ details: { documentId: before[0] } });

      // new consent with a new upload starts again
      expect((await upload(farmerId, await photo())).status).toBe(201);
      expect((await api('get', `/farmers/${farmerId}`)).body.photoUrl).not.toBeNull();
    });

    it('re-hash: documents stored with the old base64 hash get the byte hash, once', async () => {
      const storage = t.app.get(StorageService);
      const file = await photo();
      const key = `${other}/DOC-LEGACY-1.jpg`;
      await storage.put('FARMER_DOCUMENTS', key, file, { mimeType: 'image/jpeg', sha256: 'legacy' });
      const legacy = createHash('sha256').update(file.toString('base64')).digest('hex');
      await ds.query(
        `INSERT INTO farmer_documents (id, farmer_id, doc_type, file_name, mime_type, size_bytes, sha256, storage_key, consent_given, uploaded_by)
         VALUES ('DOC-LEGACY-1', $1, 'OTHER', 'old.jpg', 'image/jpeg', $2, $3, $4, true, 'test')`,
        [other, file.length, legacy, key]
      );
      const first = await rehashFarmerDocuments(ds, storage);
      expect(first.updated).toContain('DOC-LEGACY-1');
      const [row] = await ds.query(`SELECT sha256 FROM farmer_documents WHERE id = 'DOC-LEGACY-1'`);
      expect(row.sha256).toBe(createHash('sha256').update(file).digest('hex'));
      expect((await rehashFarmerDocuments(ds, storage)).updated).toEqual([]);
    });
  });

  describe('re-verification and changes from the registries', () => {
    let n = 500;
    let kebele: string;
    let region: string;
    const ids: Record<string, string> = {};
    /** The simulated registries' whole-service outage switches (read on every call). */
    const outage = (on: boolean) => {
      for (const r of ['fayda', 'nrlais', 'ati']) t.app.get(ConfigService).get<RegistryConfig>(`registries.${r}`)!.simulateOutage = on;
    };
    const register = async (key: string, body: Record<string, unknown>) => {
      const r = await api('post', '/farmers').send(newFarmer(++n, body));
      expect(r.status).toBe(201);
      ids[key] = r.body.id;
      return r.body;
    };
    const farmer = async (id: string) => (await api('get', `/farmers/${id}`)).body;

    beforeAll(async () => {
      kebele = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
      region = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
      // registered while every registry is down: all three checks pending
      outage(true);
      try {
        const c = simulatedCitizen('FAN-4444-5555-6666');
        const a = await register('back', { faydaId: 'FAN-4444-5555-6666', firstName: c.firstName, gender: c.gender });
        expect(a).toMatchObject({ faydaStatus: 'FAYDA_VERIFICATION_PENDING', atiStatus: 'PENDING' });
        expect(a.farms[0].landCertStatus).toBe('PENDING');
        // ... and ones the registries will not confirm
        await register('unknown', { faydaId: 'FAN-4444-5555-0000', landCertNumber: 'LAND-UNKNOWN-1' });
        await register('elsewhere', { faydaId: 'FAN-4444-5555-7777' });
      } finally {
        outage(false);
      }
      // verified at registration, but the DA typed father's and grandfather's names differently from Fayda
      const d = simulatedCitizen('FAN-4444-5555-1234');
      await register('changed', { faydaId: 'FAN-4444-5555-1234', firstName: d.firstName, gender: d.gender, middleName: 'Typed', lastName: 'Differently' });
    });

    it('a development agent may not start a run; a kebele officer runs it for their kebele', async () => {
      expect((await api('post', '/farmers/verification/run')).status).toBe(403);
      const r = await t.call('post', '/farmers/verification/run', kebele);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        faydaVerified: expect.any(Number), faydaFailed: expect.any(Number), landVerified: expect.any(Number), landNotFound: expect.any(Number),
        atiConflict: expect.any(Number), proposals: expect.any(Number)
      });
      for (const k of ['faydaVerified', 'faydaFailed', 'landVerified', 'landNotFound', 'atiConflict', 'proposals'] as const) expect(r.body[k]).toBeGreaterThanOrEqual(1);
      const [run] = await ds.query(`SELECT details, user_id, unit_id FROM audit_log WHERE action = 'FARMER_REGISTRY_SYNC_RUN' ORDER BY seq DESC LIMIT 1`);
      expect(run).toMatchObject({ user_id: 'U-KEB-01', unit_id: 'KEB-01' });
      expect(JSON.parse(run.details)).toMatchObject({ checked: r.body.checked });
    });

    it('checks pending while a registry was down are completed, logged and notified', async () => {
      const a = await farmer(ids.back);
      expect(a).toMatchObject({ faydaStatus: 'VERIFIED_ACTIVE', atiStatus: 'NOT_FOUND', landCertVerified: true });
      expect(a.nationalIdNumber).toBe(simulatedCitizen('FAN-4444-5555-6666').nationalIdNumber);
      const log = (await api('get', `/farmers/${ids.back}/verifications`)).body.map((v: any) => `${v.kind}:${v.result}`);
      expect(log).toEqual(expect.arrayContaining(['FAYDA:UNAVAILABLE', 'FAYDA:VERIFIED', 'NRLAIS:UNAVAILABLE', 'NRLAIS:VERIFIED', 'ATI:UNAVAILABLE', 'ATI:NO_MATCH']));
      const [note] = await ds.query(`SELECT title, message FROM notifications WHERE recipient_user_id = 'U-DA-01' AND link = $1 ORDER BY id DESC LIMIT 1`, [`/farmers/${ids.back}`]);
      expect(note).toMatchObject({ title: 'Farmer verified', message: expect.stringContaining('Fayda') });
    });

    it('checks the registries do not confirm are flagged for follow-up (DA and kebele officer told)', async () => {
      const u = await farmer(ids.unknown);
      expect(u.faydaStatus).toBe('FAYDA_VERIFICATION_FAILED');
      expect(u.farms[0].landCertStatus).toBe('NOT_FOUND');
      expect((await farmer(ids.elsewhere)).atiStatus).toBe('CONFLICT');
      const notes = await ds.query(`SELECT recipient_user_id, recipient_role, recipient_unit_id FROM notifications WHERE title = 'Farmer check failed' AND link = $1`, [`/farmers/${ids.unknown}`]);
      expect(notes).toEqual(expect.arrayContaining([
        expect.objectContaining({ recipient_user_id: 'U-DA-01' }),
        expect.objectContaining({ recipient_role: 'KEBELE', recipient_unit_id: 'KEB-01' })
      ]));

      const issues = (await t.call('get', '/farmers/verification/issues', kebele)).body;
      expect(issues.find((i: any) => i.farmerId === ids.unknown).issues).toEqual(['FAYDA_FAILED', 'LAND_NOT_FOUND']);
      // registered during the outage with names Fayda holds differently: changes to review as well
      expect(issues.find((i: any) => i.farmerId === ids.elsewhere).issues).toEqual(['ATI_CONFLICT', 'CHANGES_TO_REVIEW']);
      // its checks are complete; only the names it was registered with differ from Fayda
      expect(issues.find((i: any) => i.farmerId === ids.back).issues).toEqual(['CHANGES_TO_REVIEW']);
    });

    it('Fayda’s different names become proposals; the kebele officer accepts one and rejects the other', async () => {
      const changes = (await t.call('get', '/farmers/verification/changes', kebele)).body.filter((c: any) => c.farmerId === ids.changed);
      const d = simulatedCitizen('FAN-4444-5555-1234');
      expect(changes.map((c: any) => [c.field, c.currentValue, c.proposedValue]).sort()).toEqual([
        ['lastName', 'Differently', d.lastName], ['middleName', 'Typed', d.middleName]
      ]);
      expect((await api('get', `/farmers/${ids.changed}`)).body.name).toBe(`${d.firstName} Typed Differently`);

      const last = changes.find((c: any) => c.field === 'lastName');
      const middle = changes.find((c: any) => c.field === 'middleName');
      expect((await api('post', `/farmers/${ids.changed}/changes/${last.id}/decision`).send({ accept: true })).status).toBe(403); // DA
      const ok = await t.call('post', `/farmers/${ids.changed}/changes/${last.id}/decision`, kebele).send({ accept: true, comment: 'Matches the ID card' });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ status: 'ACCEPTED', farmerName: `${d.firstName} Typed ${d.lastName}` });
      expect(await lastAudit('FARMER_CHANGE_ACCEPTED', ids.changed)).toMatchObject({
        old: { lastName: 'Differently', name: `${d.firstName} Typed Differently` }, new: { lastName: d.lastName, name: `${d.firstName} Typed ${d.lastName}` }
      });
      expect((await t.call('post', `/farmers/${ids.changed}/changes/${middle.id}/decision`, kebele).send({ accept: false, comment: 'Kept' })).body.status).toBe('REJECTED');
      expect((await t.call('post', `/farmers/${ids.changed}/changes/${middle.id}/decision`, kebele).send({ accept: true })).status).toBe(409);
      const f = await farmer(ids.changed);
      expect([f.middleName, f.lastName]).toEqual(['Typed', d.lastName]);
      expect((await api('get', `/farmers/${ids.changed}/changes`)).body.map((c: any) => c.status).sort()).toEqual(['ACCEPTED', 'REJECTED']);
    });

    it('another kebele’s officer sees none of it', async () => {
      const koka = await t.loginAsUser(SEED_USERS.KOKA_KEBELE);
      expect((await t.call('get', '/farmers/verification/issues', koka)).body.some((i: any) => i.farmerId === ids.unknown)).toBe(false);
      expect((await t.call('get', '/farmers/verification/changes?status=ACCEPTED', koka)).body).toEqual([]);
      expect((await t.call('post', `/farmers/${ids.changed}/changes/1/decision`, koka).send({ accept: true })).status).toBe(403);
    });

    it('reconciliation report: one row per unit below, totals, CSV and Excel exports (audited)', async () => {
      const r = (await t.call('get', '/farmers/verification/report', region)).body;
      expect(r).toMatchObject({ unitId: 'REG-OROMIA', unitName: 'Oromia Region' });
      expect(r.rows.map((x: any) => x.unitId)).toContain('ZONE-OR-ESHEWA');
      const eshewa = r.rows.find((x: any) => x.unitId === 'ZONE-OR-ESHEWA');
      expect(eshewa.faydaFailed).toBeGreaterThanOrEqual(1);
      expect(eshewa.landNotFound).toBeGreaterThanOrEqual(1);
      expect(eshewa.atiConflict).toBeGreaterThanOrEqual(1);
      expect(r.totals.farmers).toBe(r.rows.reduce((s: number, x: any) => s + x.farmers, 0));
      const [{ n: inOromia }] = await ds.query(`SELECT count(*)::int AS n FROM farmers WHERE region_id = 'REG-OROMIA' AND NOT deleted`);
      expect(r.totals.farmers).toBe(inOromia);

      const kebeleView = (await t.call('get', '/farmers/verification/report', kebele)).body;
      expect(kebeleView.rows).toHaveLength(1); // a kebele has no unit below: its own row
      expect((await t.call('get', '/farmers/verification/report?unitId=REG-AMHARA', region)).status).toBe(403);

      const csv = await t.call('get', '/farmers/verification/report/export?format=csv', region);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      expect(csv.text.split('\n')[0]).toMatch(/^\uFEFF?Unit,Type,Farmers,Fayda verified,.*,ATI conflict,Changes to review$/);
      const xlsx = await t.call('get', '/farmers/verification/report/export?format=xlsx', region);
      expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
      const [audit] = await ds.query(`SELECT details FROM audit_log WHERE action = 'DATA_EXPORT' ORDER BY seq DESC LIMIT 1`);
      expect(JSON.parse(audit.details)).toMatchObject({ export: 'FARMER_RECONCILIATION', format: 'xlsx' });
    });
  });

  describe('list', () => {
    it('filters by unit (with its subtree), land certificate search, Fayda status, gender; sorts by total area', async () => {
      const inAdama = (await t.call('get', '/farmers?unitId=WOR-OR-ADAMA', oromia)).body;
      expect(inAdama.length).toBeGreaterThan(0);
      expect(inAdama.every((f: any) => f.woredaId === 'WOR-OR-ADAMA')).toBe(true);

      const byCert = (await t.call('get', '/farmers?q=38291', oromia)).body;
      expect(byCert.map((f: any) => f.id)).toEqual(['FARM-2026-04823']);

      const pending = (await t.call('get', '/farmers?faydaStatus=FAYDA_VERIFICATION_PENDING', oromia)).body;
      expect(pending.length).toBeGreaterThan(0);
      expect(pending.every((f: any) => f.faydaStatus === 'FAYDA_VERIFICATION_PENDING')).toBe(true);

      const women = (await t.call('get', '/farmers?gender=Female', admin)).body;
      expect(women.every((f: any) => f.gender === 'Female')).toBe(true);

      const sorted = (await t.call('get', '/farmers?sort=farmSize&order=desc', admin)).body.map((f: any) => f.farmSizeHa);
      expect(sorted).toEqual([...sorted].sort((a: number, b: number) => b - a));
    });
  });
});
