import * as crypto from 'crypto';
import { buildOpenApiDocument } from '../src/main';
import { DEMO_PASSWORD, DEMO_PIN } from '../src/database/seeds/seed.service';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { photo } from './helpers/images';
import { registerTestWorkflows } from './helpers/workflow-fixtures';
import { WorkflowRegistry } from '../src/modules/workflow/workflow.registry';
import { WorkflowService } from '../src/modules/workflow/workflow.service';
import { DataSource } from 'typeorm';
import { AlertsService } from '../src/modules/alerts/alerts.service';

const PIN = DEMO_PIN;

const ADAMA_FARMER = 'FARM-2026-04821';
const LUME_FARMER = 'FARM-2026-04823';

const SCOPED =
  /^\/api\/(demand|audit|farmers|integrations\/(fayda|nrlais|nsis)|kebele|reviews|aggregation|regions|quota|meta|bootstrap|dashboard|copilot|v1\/admin-units|v1\/workflow|(v1\/)?alerts|national|integrations\/(procurement|quality|logistics|financials)|reports)(\/|$)/;

const EXEMPT: Record<string, string> = {
  'GET /api/v1/admin-units/boundary/mine': 'addresses no unit: returns only the outline of the caller\'s own region (covered in admin-units.e2e-spec)',
  'GET /api/farmers/recommendation': 'agronomic formula preview; no unit data',
  'POST /api/regions/{id}/submissions/{sid}/acknowledge': 'national:edit only (MoA acknowledges every region)',
  'GET /api/quota/weights': 'national quota formula weights (Phase 8 decides regional visibility of the model)',
  'PUT /api/quota/weights': 'quota:generate, national only',
  'GET /api/quota/provisional': 'national quota model preview (Phase 8)',
  'POST /api/quota/runs': 'quota:generate, national only',
  'GET /api/quota/runs': 'national quota runs (Phase 8)',
  'GET /api/quota/runs/compare': 'national quota runs (Phase 8)',
  'GET /api/quota/runs/{id}': 'national quota runs (Phase 8)',
  'POST /api/quota/runs/{id}/publish': 'quota:generate, national only',
  'POST /api/quota/adjustment-requests/{id}/review': 'quota:decide, national only',
  'POST /api/quota/adjustment-requests/{id}/decide': 'quota:decide, national only',
  'POST /api/quota/adjustment-requests/{id}/appeal-decision': 'quota:decide, national only',
  'POST /api/quota/letters': 'quota:letter, national only',
  'POST /api/quota/procurement-requests': 'po:transmit, national procurement',
  'GET /api/quota/procurement-requests': 'national procurement (MoA / EABC)',
  'GET /api/quota/procurement-requests/{id}': 'national procurement (MoA / EABC)',
  'POST /api/quota/procurement-requests/{id}/status': 'po:acknowledge, EABC',
  'GET /api/meta': 'system metadata, no unit data',
  'GET /api/audit/actions': 'action names only, no entries',
  'POST /api/demand/escalations/process': 'system SLA job over every pending request; returns counts only',
  'GET /api/audit/verify': 'chain status only (valid, entry count, head hash), no entry content',

  ...Object.fromEntries(
    ['assign', 'resolve', 'close', 'reopen', 'snooze', 'toggle'].flatMap((a) => [
      [`POST /api/alerts/{id}/${a}`, 'alerts:manage, national roles only'],
      [`POST /api/v1/alerts/{id}/${a}`, 'alerts:manage, national roles only']
    ])
  ),

  'GET /api/national/net-import': 'national total, no per-area rows',
  'GET /api/national/carry-over': 'national stock by facility tier, no per-area rows',
  'PATCH /api/national/carry-over/{type}': 'national:edit, national roles only',
  'GET /api/national/ftwg/sessions': 'national technical committee record, no per-area rows',
  'GET /api/national/ftwg/sessions/{id}': 'national technical committee record, no per-area rows',
  'GET /api/national/ftwg/sessions/{id}/minutes': 'national technical committee record, no per-area rows',
  'POST /api/national/ftwg/sessions': 'ftwg:manage, national roles only',
  'POST /api/national/ftwg/sessions/{id}/vote': 'ftwg:vote, national roles only',
  'POST /api/national/ftwg/sessions/{id}/close': 'ftwg:manage, national roles only',
  'POST /api/national/ftwg/sessions/{id}/action-items': 'ftwg:manage, national roles only',
  'PATCH /api/national/ftwg/action-items/{itemId}': 'ftwg:participate, national roles only',
  'POST /api/national/documents': 'national:edit, national roles only',
  'POST /api/national/documents/{id}/sign': 'document:sign, national roles only',
  'POST /api/national/documents/{id}/reject': 'document:sign, national roles only',
  'GET /api/national/documents/{id}/verify': 'signature verification result, no area data',

  'GET /api/integrations/procurement': 'national tenders and vessels, no area',
  'GET /api/integrations/quality': 'national quality inspections, no area',
  'GET /api/integrations/quality/coc/{code}/verify': 'public certificate verification, no area',
  'PUT /api/integrations/procurement/tenders/{tenderNo}': 'integrations:write, national partner feed',
  'PUT /api/integrations/procurement/vessels/{imo}': 'integrations:write, national partner feed',
  'POST /api/integrations/quality/inspections': 'integrations:write, national partner feed',
  'PUT /api/integrations/logistics/trucks/{truckId}': 'integrations:write, national partner feed',
  'PUT /api/integrations/logistics/warehouses/{name}': 'integrations:write, national partner feed',
  'PUT /api/integrations/financials/ecx-prices/{commodity}': 'integrations:write, national partner feed',

  'GET /api/reports/daily-summary/dates': 'report date labels only',
  'POST /api/reports/daily-summary/dates': 'reports:edit, national roles only',
  'PUT /api/reports/daily-summary/{date}/{regionId}/{fertilizerType}': 'reports:edit, national roles only',
  'POST /api/reports/regional/lots': 'reports:edit, national roles only',
  'PATCH /api/reports/regional/lots/{lotId}/unions/{unionId}/loads': 'reports:edit, national roles only',
  'POST /api/reports/regional/lots/{lotId}/dispatches': 'reports:edit, national roles only',
  'POST /api/reports/regional/lots/{lotId}/dates': 'reports:edit, national roles only',
  'POST /api/reports/regional/lots/{lotId}/unions': 'reports:edit, national roles only',
  'GET /api/dashboard/overview': 'national headline figures; rebuilt on scoped totals in Phase 10',
  'POST /api/copilot/ask': 'answers from national figures; scoped in Phase 10'
};

describe('Unified scope: wrong unit → 403 (e2e)', () => {
  let t: TestApi;
  const tok: Record<string, string> = {};

  const rec: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) => t.call(method, url, tok[who]);
  const outOfScope = (r: { status: number; body: any }) => {
    expect({ status: r.status, code: r.body?.error?.code }).toEqual({ status: 403, code: 'OUT_OF_SCOPE' });
  };

  const adamaPackages = async (): Promise<{ kebele: string; woreda: string }> => {
    const current = () => api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'WONJI');
    const k = (await current()).body;
    if (k.status === 'OPEN') expect((await api('post', `/reviews/packages/${k.id}/submit`, 'WONJI').send({ pin: PIN })).status).toBe(200);
    const submitted = (await current()).body;
    return { kebele: submitted.id, woreda: submitted.parentPackageId };
  };

  beforeAll(async () => {
    t = await startTestApi();
    const users: Record<string, string> = {
      ADAMA: SEED_USERS.ADAMA_WOREDA,
      LUME: SEED_USERS.LUME_WOREDA,
      WONJI: SEED_USERS.WONJI_KEBELE,
      KOKA: SEED_USERS.KOKA_KEBELE,
      DA_WONJI: SEED_USERS.DA_WONJI,
      DA_KOKA: SEED_USERS.DA_KOKA,
      ZONE: SEED_USERS.EAST_SHEWA_ZONE,
      OROMIA: SEED_USERS.OROMIA_REGION,
      AMHARA: SEED_USERS.AMHARA_REGION
    };
    for (const [k, email] of Object.entries(users)) tok[k] = await t.loginAsUser(email);
    tok.MOA = await t.loginAs('MOA');

    const doc = await t
      .call('post', `/farmers/${ADAMA_FARMER}/documents`, tok.DA_WONJI)
      .field('docType', 'PHOTO')
      .field('consent', 'true')
      .attach('file', await photo(), { filename: 'farmer.jpg', contentType: 'image/jpeg' });
    expect(doc.status).toBe(201);
    rec.doc = doc.body.id;

    const req = await api('post', '/quota/adjustment-requests', 'OROMIA').send({
      direction: 'INCREASE',
      amountMT: 1000,
      justificationType: 'NEW_IRRIGATION_SCHEME',
      justification: 'Scope test: new irrigation scheme'
    });
    expect(req.status).toBe(201);
    rec.request = req.body.id;

    const amd = await api('post', '/quota/allocations/QA-OR-ADAMA/amendments', 'ADAMA').send({
      type: 'QUANTITY_REDUCTION',
      proposed: { npsbMT: 100 },
      justification: 'Scope test: supply shortfall'
    });
    expect(amd.status).toBe(201);
    rec.amendment = amd.body.id;

    const letters = await api('post', '/quota/letters', 'MOA').send({ regionIds: ['REG-OROMIA', 'REG-AMHARA'], pin: PIN });
    expect(letters.status).toBe(201);
    rec.oromiaLetter = letters.body.find((l: any) => l.regionId === 'REG-OROMIA').id;

    const ds = t.app.get(DataSource);

    const koka = await t.app.get(AlertsService).raise({
      severity: 'MEDIUM_YELLOW',
      title: 'Kebele approvals overdue in Koka Negewo',
      category: 'Pending Approvals',
      sourceType: 'KEBELE',
      sourceId: 'KEB-04'
    });
    expect(koka.unitId).toBe('KEB-04');
    rec.kokaAlert = koka.id;
    rec.nationalAlert = (await ds.query(`SELECT id FROM alerts WHERE unit_id IS NULL LIMIT 1`))[0].id;
    rec.oromiaLot = (await ds.query(`SELECT lot_id FROM vessel_lots WHERE region_id = 'oromia' LIMIT 1`))[0].lot_id;
    rec.adamaSubmission = (await ds.query(`SELECT id FROM demand_submissions WHERE farmer_id = $1 LIMIT 1`, [ADAMA_FARMER]))[0].id;

    const admin = await t.loginAs('ADMIN');
    expect(
      (
        await t
          .call('post', '/roles', admin)
          .send({ id: 'WOREDA_UNIT_ADMIN', name: 'Woreda unit administrator', baseRole: 'WOREDA', permissions: ['units:manage'] })
      ).status
    ).toBe(201);
    for (const [key, unit] of [
      ['ADAMA_UA', 'WOR-OR-ADAMA'],
      ['LUME_UA', 'WOR-OR-LUME']
    ]) {
      const email = `${key.toLowerCase()}@scope.test`;
      const created = await t
        .call('post', '/users', admin)
        .send({
          name: `${key} unit admin`,
          email,
          role: 'WOREDA_UNIT_ADMIN',
          adminUnitId: unit,
          password: DEMO_PASSWORD,
          mustChangePassword: false
        });
      expect(created.status).toBe(201);
      tok[key] = await t.loginAsUser(email);
    }

    expect(
      (
        await t
          .call('post', '/roles', admin)
          .send({ id: 'WOREDA_AUDITOR', name: 'Woreda auditor', baseRole: 'WOREDA', permissions: ['audit:read'] })
      ).status
    ).toBe(201);
    for (const [key, unit] of [
      ['ADAMA_AUD', 'WOR-OR-ADAMA'],
      ['LUME_AUD', 'WOR-OR-LUME']
    ]) {
      const email = `${key.toLowerCase()}@scope.test`;
      const created = await t
        .call('post', '/users', admin)
        .send({
          name: `${key} auditor`,
          email,
          role: 'WOREDA_AUDITOR',
          adminUnitId: unit,
          password: DEMO_PASSWORD,
          mustChangePassword: false
        });
      expect(created.status).toBe(201);
      tok[key] = await t.loginAsUser(email);
    }
    const pc = await api('post', '/v1/admin-units', 'ADAMA_UA').send({
      type: 'PC',
      parentId: 'KEB-01',
      id: 'PC-SCOPE-ADAMA',
      name: 'Scope test cooperative'
    });
    expect(pc.status).toBe(201);
    rec.adamaPc = pc.body.id;

    registerTestWorkflows(t.app.get(WorkflowRegistry));
    rec.case = (await t.app.get(WorkflowService).open('TEST_PACKAGE_REVIEW', { id: 'WOR-OR-ADAMA' }, 'WOR-OR-ADAMA', 'MEHER-2026')).id;
  });

  afterAll(async () => {
    await t?.close();
  });

  const subtree = async (unitId: string): Promise<string[]> =>
    (
      await t.app.get(DataSource).query(`SELECT id FROM admin_units WHERE path <@ (SELECT path FROM admin_units WHERE id = $1)`, [unitId])
    ).map((r: any) => r.id);

  const CASES: Record<string, () => Promise<void>> = {
    'GET /api/audit': async () => {
      const lume = await subtree('WOR-OR-LUME');
      const items = (await api('get', '/audit?pageSize=200', 'LUME_AUD')).body.items;
      expect(items.some((e: any) => e.target === rec.adamaPc)).toBe(false);
      expect(items.some((e: any) => e.unitId === 'WOR-OR-LUME')).toBe(true);
      expect(items.every((e: any) => lume.includes(e.unitId))).toBe(true);
      outOfScope(await api('get', '/audit?unitId=WOR-OR-ADAMA', 'LUME_AUD'));
      expect((await api('get', `/audit?target=${rec.adamaPc}`, 'ADAMA_AUD')).body.total).toBeGreaterThan(0);
    },
    'GET /api/audit/export': async () => {
      outOfScope(await api('get', '/audit/export?unitId=WOR-OR-ADAMA', 'LUME_AUD'));
      const csv = (await api('get', '/audit/export', 'LUME_AUD')).text;
      expect(csv).toContain('WOR-OR-LUME');
      expect(csv).not.toContain(rec.adamaPc);
    },
    'GET /api/audit/dashboard': async () => {
      const lume = await subtree('WOR-OR-LUME');
      const d = (await api('get', '/audit/dashboard', 'LUME_AUD')).body;
      expect(d.recentPrivileged.length).toBeGreaterThan(0);
      expect(d.recentPrivileged.every((e: any) => lume.includes(e.unitId))).toBe(true);
      expect(d.totals.entries).toBeLessThan((await api('get', '/audit/dashboard', 'MOA')).body.totals.entries);
    },

    'GET /api/farmers': async () => {
      const lume = (await api('get', '/farmers', 'LUME')).body;
      expect(lume.some((f: any) => f.id === LUME_FARMER)).toBe(true);
      expect(lume.every((f: any) => f.woredaId === 'WOR-OR-LUME')).toBe(true);
      expect((await api('get', '/farmers', 'ADAMA')).body.some((f: any) => f.id === ADAMA_FARMER)).toBe(true);
    },
    'GET /api/farmers/{id}': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}`, 'LUME'));
      expect((await api('get', `/farmers/${ADAMA_FARMER}`, 'ADAMA')).status).toBe(200);
    },
    'GET /api/farmers/{id}/history': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}/history`, 'LUME'));
      expect((await api('get', `/farmers/${ADAMA_FARMER}/history`, 'ADAMA')).status).toBe(200);
    },
    'GET /api/farmers/{id}/demand-history': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}/demand-history`, 'LUME'));
      const res = await api('get', `/farmers/${ADAMA_FARMER}/demand-history`, 'ADAMA');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    },
    'POST /api/farmers': async () => {
      outOfScope(
        await api('post', '/farmers', 'DA_KOKA').send({
          firstName: 'Scope',
          lastName: 'Test',
          phone: '0911000999',
          landCertNumber: 'NRLAIS-OR-AD-SCOPE-1',
          farmSizeHa: 1,
          kebeleId: 'KEB-01',
          reqNpsb: 1,
          reqUrea: 1,
          consent: true
        })
      );
    },
    'POST /api/farmers/lookup': async () => {
      outOfScope(await api('post', '/farmers/lookup', 'DA_KOKA').send({ faydaId: 'FAN-1234-5678-9012', kebeleId: 'KEB-01' }));
      expect((await api('post', '/farmers/lookup', 'DA_KOKA').send({ faydaId: 'FAN-1234-5678-9012' })).status).toBe(200);
    },
    'POST /api/farmers/sync': async () => {
      const data = {
        firstName: 'Scope',
        lastName: 'Sync',
        phone: '0911000998',
        landCertNumber: 'NRLAIS-OR-AD-SCOPE-2',
        farmSizeHa: 1,
        kebeleId: 'KEB-01',
        reqNpsb: 1,
        reqUrea: 1
      };
      const checksum = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
      const r = await api('post', '/farmers/sync', 'DA_KOKA').send({
        deviceId: 'DEV-SCOPE',
        records: [{ clientUuid: 'scope-sync-1', operation: 'CREATE', clientUpdatedAt: '2026-08-25 08:00:00', checksum, data }]
      });
      expect(r.status).toBe(200);
      expect(r.body.results[0]).toMatchObject({
        status: 'FAILED',
        error: expect.stringMatching(/outside your assigned administrative area/)
      });
    },
    'PATCH /api/farmers/{id}': async () => {
      outOfScope(await api('patch', `/farmers/${ADAMA_FARMER}`, 'DA_KOKA').send({ farmSizeHa: 2 }));
    },
    'DELETE /api/farmers/{id}': async () => {
      outOfScope(await api('delete', `/farmers/${ADAMA_FARMER}`, 'DA_KOKA').send({ reason: 'Scope test delete' }));
    },
    'POST /api/farmers/{id}/farms': async () => {
      outOfScope(
        await api('post', `/farmers/${ADAMA_FARMER}/farms`, 'DA_KOKA').send({ landCertNumber: 'NRLAIS-OR-AD-55001-2025', sizeHa: 1 })
      );
    },
    'PATCH /api/farmers/{id}/farms/{farmId}': async () => {
      outOfScope(await api('patch', `/farmers/${ADAMA_FARMER}/farms/PLOT-2026-04821`, 'DA_KOKA').send({ sizeHa: 2 }));
    },
    'DELETE /api/farmers/{id}/farms/{farmId}': async () => {
      outOfScope(await api('delete', `/farmers/${ADAMA_FARMER}/farms/PLOT-2026-04821`, 'DA_KOKA').send({ reason: 'Scope test remove' }));
    },
    'POST /api/farmers/{id}/documents': async () => {
      outOfScope(
        await t
          .call('post', `/farmers/${ADAMA_FARMER}/documents`, tok.DA_KOKA)
          .field('docType', 'PHOTO')
          .field('consent', 'true')
          .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { filename: 'x.jpg', contentType: 'image/jpeg' })
      );
    },
    'POST /api/farmers/{id}/documents/{docId}/remove': async () => {
      outOfScope(
        await api('post', `/farmers/${ADAMA_FARMER}/documents/${rec.doc}/remove`, 'DA_KOKA').send({ reason: 'Scope test removal' })
      );
    },
    'POST /api/farmers/{id}/consent/withdraw': async () => {
      outOfScope(await api('post', `/farmers/${ADAMA_FARMER}/consent/withdraw`, 'DA_KOKA').send({ reason: 'Scope test withdrawal' }));
    },
    'GET /api/farmers/{id}/verifications': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}/verifications`, 'LUME'));
      expect((await api('get', `/farmers/${ADAMA_FARMER}/verifications`, 'ADAMA')).status).toBe(200);
    },
    'GET /api/farmers/{id}/changes': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}/changes`, 'LUME'));
      expect((await api('get', `/farmers/${ADAMA_FARMER}/changes`, 'ADAMA')).status).toBe(200);
    },
    'POST /api/farmers/{id}/changes/{changeId}/decision': async () => {
      outOfScope(await api('post', `/farmers/${ADAMA_FARMER}/changes/1/decision`, 'LUME').send({ accept: true }));
    },
    'POST /api/farmers/verification/run': async () => {
      outOfScope(await api('post', '/farmers/verification/run?unitId=WOR-OR-ADAMA', 'LUME'));
    },
    'GET /api/farmers/verification/issues': async () => {
      outOfScope(await api('get', '/farmers/verification/issues?unitId=WOR-OR-ADAMA', 'LUME'));
      const lume = (await api('get', '/farmers/verification/issues', 'LUME')).body;
      expect(lume.every((i: any) => i.farmerId !== ADAMA_FARMER)).toBe(true);
    },
    'GET /api/farmers/verification/changes': async () => {
      outOfScope(await api('get', '/farmers/verification/changes?unitId=WOR-OR-ADAMA', 'LUME'));
    },
    'GET /api/farmers/verification/report': async () => {
      outOfScope(await api('get', '/farmers/verification/report?unitId=WOR-OR-ADAMA', 'LUME'));
      expect((await api('get', '/farmers/verification/report', 'LUME')).body.unitId).toBe('WOR-OR-LUME');
    },
    'GET /api/farmers/verification/report/export': async () => {
      outOfScope(await api('get', '/farmers/verification/report/export?unitId=WOR-OR-ADAMA', 'LUME'));
    },
    'GET /api/farmers/{id}/documents': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}/documents`, 'LUME'));
      expect((await api('get', `/farmers/${ADAMA_FARMER}/documents`, 'ADAMA')).status).toBe(200);
    },
    'GET /api/farmers/{id}/documents/{docId}/file': async () => {
      outOfScope(await api('get', `/farmers/${ADAMA_FARMER}/documents/${rec.doc}/file`, 'DA_KOKA'));
      expect((await api('get', `/farmers/${ADAMA_FARMER}/documents/${rec.doc}/file`, 'ADAMA')).status).toBe(200);
    },
    'GET /api/integrations/nsis/{regionId}': async () => {
      outOfScope(await api('get', '/integrations/nsis/REG-OROMIA', 'AMHARA'));
      expect((await api('get', '/integrations/nsis/REG-OROMIA', 'ADAMA')).status).toBe(200);
    },

    'GET /api/demand/submissions': async () => {
      const adama = (await api('get', '/demand/submissions', 'ADAMA')).body;
      expect(adama.length).toBeGreaterThan(0);
      const lume = (await api('get', '/demand/submissions', 'LUME')).body;
      expect(lume.length).toBeGreaterThan(0);
      expect(adama.some((a: any) => lume.some((l: any) => l.id === a.id))).toBe(false);
    },
    'GET /api/demand/submissions/{id}': async () => {
      outOfScope(await api('get', `/demand/submissions/${rec.adamaSubmission}`, 'LUME'));
      const ok = await api('get', `/demand/submissions/${rec.adamaSubmission}`, 'ADAMA');
      expect(ok.status).toBe(200);
      expect(ok.body.id).toBe(rec.adamaSubmission);
      expect(ok.body.lines.length).toBeGreaterThan(0);
      expect(ok.body.farmer.id).toBe(ADAMA_FARMER);
      expect(ok.body.farmSizeHa).toBeGreaterThan(0);
    },
    'GET /api/demand/recommendations/{farmerId}': async () => {
      outOfScope(await api('get', `/demand/recommendations/${ADAMA_FARMER}`, 'DA_KOKA'));
      const ok = await api('get', `/demand/recommendations/${ADAMA_FARMER}`, 'ADAMA');
      expect(ok.status).toBe(200);
      expect(ok.body.farmerId).toBe(ADAMA_FARMER);
      expect(ok.body.totalFarmSizeHa).toBeGreaterThan(0);
      expect(ok.body.recommendations.length).toBeGreaterThan(0);
    },
    'GET /api/demand/farmers/{farmerId}/history': async () => {
      outOfScope(await api('get', `/demand/farmers/${ADAMA_FARMER}/history`, 'DA_KOKA'));
      const res = await api('get', `/demand/farmers/${ADAMA_FARMER}/history`, 'ADAMA');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    },
    'POST /api/demand/submissions': async () => {
      outOfScope(
        await api('post', '/demand/submissions', 'DA_KOKA').send({
          farmerId: ADAMA_FARMER,
          lines: [{ fertilizerType: 'UREA', requestedQtl: 5 }]
        })
      );
    },
    'POST /api/demand/submissions/clone': async () => {
      outOfScope(
        await api('post', '/demand/submissions/clone', 'DA_KOKA').send({
          farmerId: ADAMA_FARMER
        })
      );
    },
    'DELETE /api/demand/submissions/{id}': async () => {
      outOfScope(await api('delete', `/demand/submissions/${rec.adamaSubmission}`, 'DA_KOKA'));
    },
    'PATCH /api/demand/submissions/{id}': async () => {
      outOfScope(
        await api('patch', `/demand/submissions/${rec.adamaSubmission}`, 'DA_KOKA').send({
          notes: 'Attacked by wrong unit'
        })
      );
    },

    'GET /api/reviews/kebele/queue': async () => {
      const wonji = (await api('get', '/reviews/kebele/queue', 'WONJI')).body;
      expect(wonji.some((s: any) => s.id === rec.adamaSubmission)).toBe(true);
      const koka = (await api('get', '/reviews/kebele/queue', 'KOKA')).body;
      expect(koka.filter((s: any) => s.adminUnitId === 'KEB-01')).toEqual([]);

      outOfScope(await api('get', '/reviews/kebele/queue?adminUnitId=KEB-01', 'KOKA'));
    },
    'GET /api/reviews/kebele/metrics': async () => {
      outOfScope(await api('get', '/reviews/kebele/metrics?adminUnitId=KEB-01', 'KOKA'));
      expect((await api('get', '/reviews/kebele/metrics?adminUnitId=KEB-01', 'WONJI')).status).toBe(200);
    },
    'GET /api/reviews/kebele/submissions/{id}': async () => {
      outOfScope(await api('get', `/reviews/kebele/submissions/${rec.adamaSubmission}`, 'KOKA'));
      expect((await api('get', `/reviews/kebele/submissions/${rec.adamaSubmission}`, 'WONJI')).status).toBe(200);
    },
    'POST /api/reviews/kebele/submissions/{id}/review': async () => {
      outOfScope(
        await api('post', `/reviews/kebele/submissions/${rec.adamaSubmission}/review`, 'KOKA').send({ action: 'APPROVE', pin: PIN })
      );
      outOfScope(
        await api('post', `/reviews/kebele/submissions/${rec.adamaSubmission}/review`, 'KOKA').send({
          action: 'REJECT',
          pin: PIN,
          comments: 'Scope test'
        })
      );
    },
    'POST /api/reviews/kebele/submissions/bulk-review': async () => {
      outOfScope(
        await api('post', '/reviews/kebele/submissions/bulk-review', 'KOKA').send({
          action: 'APPROVE',
          pin: PIN,
          targetAdminUnitId: 'KEB-01',
          targetSeasonId: 'MEHER-2026',
          submissionIds: [rec.adamaSubmission]
        })
      );

      const r = await api('post', '/reviews/kebele/submissions/bulk-review', 'KOKA').send({
        action: 'REJECT',
        pin: PIN,
        commonComments: 'Scope test',
        targetAdminUnitId: 'KEB-04',
        targetSeasonId: 'MEHER-2026',
        submissionIds: [rec.adamaSubmission]
      });
      expect(r.status).toBe(400);
    },
    'POST /api/reviews/kebele/submissions/reopen': async () => {
      outOfScope(
        await api('post', '/reviews/kebele/submissions/reopen', 'KOKA').send({
          submissionIds: [rec.adamaSubmission],
          comments: 'Scope test'
        })
      );
    },

    'GET /api/reviews/packages/kebele/current': async () => {
      const wonji = await api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'WONJI');
      expect(wonji.status).toBe(200);
      expect(wonji.body.adminUnitId).toBe('KEB-01');
      expect((await api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'ADAMA')).status).toBe(200);
      outOfScope(await api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'KOKA'));
      outOfScope(await api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'LUME'));
    },
    'POST /api/reviews/packages/{id}/submit': async () => {
      const pkg = (await api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'WONJI')).body;
      outOfScope(await api('post', `/reviews/packages/${pkg.id}/submit`, 'KOKA').send({ pin: PIN }));
      expect((await api('get', '/reviews/packages/kebele/current?unitId=KEB-01', 'WONJI')).body.status).toBe(pkg.status);
    },

    'GET /api/reviews/packages': async () => {
      const { kebele } = await adamaPackages();
      expect((await api('get', '/reviews/packages?level=woreda', 'ADAMA')).body.map((p: any) => p.id)).toContain(kebele);
      expect((await api('get', '/reviews/packages?level=woreda', 'LUME')).body.filter((p: any) => p.adminUnitId === 'KEB-01')).toEqual([]);
    },
    'GET /api/reviews/packages/open': async () => {
      const { woreda } = await adamaPackages();
      expect((await api('get', '/reviews/packages/open?level=woreda', 'ADAMA')).body.map((p: any) => p.id)).toContain(woreda);
      expect((await api('get', '/reviews/packages/open?level=woreda', 'LUME')).body.map((p: any) => p.id)).not.toContain(woreda);
    },
    'GET /api/reviews/packages/metrics': async () => {
      await adamaPackages();
      expect((await api('get', '/reviews/packages/metrics?level=woreda', 'ADAMA')).body.byUnit.map((u: any) => u.unitId)).toContain(
        'KEB-01'
      );
      expect((await api('get', '/reviews/packages/metrics?level=woreda', 'LUME')).body.byUnit.map((u: any) => u.unitId)).not.toContain(
        'KEB-01'
      );
    },
    'GET /api/reviews/packages/{id}': async () => {
      const { kebele, woreda } = await adamaPackages();
      expect((await api('get', `/reviews/packages/${woreda}`, 'ADAMA')).status).toBe(200);
      outOfScope(await api('get', `/reviews/packages/${woreda}`, 'LUME'));
      outOfScope(await api('get', `/reviews/packages/${kebele}`, 'KOKA'));
    },
    'POST /api/reviews/packages/{id}/decision': async () => {
      const { woreda } = await adamaPackages();
      outOfScope(await api('post', `/reviews/packages/${woreda}/decision`, 'LUME').send({ action: 'RETURN', comments: 'Scope test' }));
    },
    'POST /api/reviews/packages/{id}/adjustments': async () => {
      const { kebele, woreda } = await adamaPackages();
      outOfScope(
        await api('post', `/reviews/packages/${woreda}/adjustments`, 'LUME').send({
          memberPackageId: kebele,
          fertilizerType: 'UREA',
          newQtl: 1,
          justification: 'Scope test'
        })
      );
    },
    'GET /api/reviews/packages/{id}/export': async () => {
      const { kebele, woreda } = await adamaPackages();
      outOfScope(await api('get', `/reviews/packages/${woreda}/export?format=csv`, 'LUME'));
      outOfScope(await api('get', `/reviews/packages/${kebele}/export?format=csv`, 'KOKA'));
      expect((await api('get', `/reviews/packages/${woreda}/export?format=csv`, 'ADAMA')).status).toBe(200);
    },
    'POST /api/reviews/packages/{id}/comments': async () => {
      const { kebele } = await adamaPackages();
      outOfScope(await api('post', `/reviews/packages/${kebele}/comments`, 'KOKA').send({ text: 'Scope test' }));
    },

    'GET /api/reviews/comments': async () => {
      outOfScope(await api('get', '/reviews/comments?scopeType=WOREDA&scopeId=WOR-OR-ADAMA', 'LUME'));
      expect((await api('get', '/reviews/comments?scopeType=WOREDA&scopeId=WOR-OR-ADAMA', 'ADAMA')).status).toBe(200);

      expect((await api('get', '/reviews/comments?scopeType=ZONE&scopeId=ZONE-OR-ESHEWA', 'ADAMA')).status).toBe(200);
      outOfScope(await api('get', '/reviews/comments?scopeType=REGION&scopeId=REG-OROMIA', 'AMHARA'));
    },
    'POST /api/reviews/comments': async () => {
      outOfScope(
        await api('post', '/reviews/comments', 'LUME').send({ scopeType: 'WOREDA', scopeId: 'WOR-OR-ADAMA', text: 'Scope test comment' })
      );
    },

    'GET /api/aggregation/drilldown': async () => {
      outOfScope(await api('get', '/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA', 'LUME'));
      outOfScope(await api('get', '/aggregation/drilldown?level=KEBELE&id=KEB-01', 'LUME'));
      outOfScope(await api('get', '/aggregation/drilldown?level=REGION&id=REG-OROMIA', 'AMHARA'));

      expect((await api('get', '/aggregation/drilldown?level=ZONE&id=ZONE-OR-ESHEWA', 'ADAMA')).status).toBe(200);

      const amhara = (await api('get', '/aggregation/drilldown?level=NATIONAL', 'AMHARA')).body;
      expect(amhara.unit.id).toBe('REG-AMHARA');
      expect((await api('get', '/aggregation/drilldown?level=NATIONAL', 'MOA')).body.children).toHaveLength(14); // 6 demo regions + the 8 regions added with their outlines
    },
    'GET /api/aggregation/export': async () => {
      outOfScope(await api('get', '/aggregation/export?format=csv&level=WOREDA&id=WOR-OR-ADAMA', 'LUME'));
      outOfScope(await api('get', '/aggregation/export?format=csv&level=KEBELE&id=KEB-01', 'KOKA'));
      expect((await api('get', '/aggregation/export?format=csv&level=WOREDA&id=WOR-OR-ADAMA', 'ADAMA')).status).toBe(200);
    },
    'GET /api/aggregation/reconciliation': async () => {
      outOfScope(await api('get', '/aggregation/reconciliation?unitId=WOR-OR-ADAMA', 'LUME'));
      outOfScope(await api('get', '/aggregation/reconciliation?unitId=REG-OROMIA', 'AMHARA'));
      expect((await api('get', '/aggregation/reconciliation?unitId=WOR-OR-ADAMA', 'ADAMA')).body.unitId).toBe('WOR-OR-ADAMA');

      expect((await api('get', '/aggregation/reconciliation?unitId=ZONE-OR-ESHEWA', 'ADAMA')).status).toBe(200);
    },
    'GET /api/aggregation/national': async () => {
      const amhara = (await api('get', '/aggregation/national', 'AMHARA')).body;
      expect(amhara.regions.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
      expect(amhara.regionsWithPartialData.every((r: any) => r.id === 'REG-AMHARA')).toBe(true);
      expect((await api('get', '/aggregation/national', 'MOA')).body.regions).toHaveLength(14);
    },

    'GET /api/regions': async () => {
      expect((await api('get', '/regions', 'AMHARA')).body.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
      expect((await api('get', '/regions', 'ADAMA')).body.map((r: any) => r.id)).toEqual(['REG-OROMIA']);
    },
    'GET /api/regions/{id}': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA', 'AMHARA'));
      expect((await api('get', '/regions/REG-OROMIA', 'ADAMA')).status).toBe(200);
    },
    'GET /api/regions/submissions/inbox': async () => {
      outOfScope(await api('get', '/regions/submissions/inbox', 'AMHARA'));
    },
    'GET /api/regions/{id}/submissions/{sid}/download': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/submissions/SUB-TEST/download', 'AMHARA'));
    },
    'GET /api/regions/{id}/analysis/export': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/analysis/export?format=csv', 'AMHARA'));
    },
    'GET /api/regions/{id}/submissions/{sid}/export': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/submissions/SUB-TEST/export?format=csv', 'AMHARA'));
    },
    'GET /api/regions/{id}/soil-overlay': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/soil-overlay', 'AMHARA'));
      expect((await api('get', '/regions/REG-OROMIA/soil-overlay', 'ZONE')).status).toBe(200);
    },
    'GET /api/regions/{id}/trends': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/trends', 'AMHARA'));
      expect((await api('get', '/regions/REG-OROMIA/trends', 'ZONE')).status).toBe(200);
    },
    'POST /api/regions/{id}/alerts/evaluate': async () => {
      outOfScope(await api('post', '/regions/REG-OROMIA/alerts/evaluate', 'AMHARA').send({}));
    },
    'GET /api/regions/{id}/pre-submission-check': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/pre-submission-check', 'AMHARA'));
      expect((await api('get', '/regions/REG-OROMIA/pre-submission-check', 'OROMIA')).status).toBe(200);
    },
    'POST /api/regions/{id}/submissions/prepare': async () => {
      outOfScope(await api('post', '/regions/REG-OROMIA/submissions/prepare', 'AMHARA').send({ seasonId: 'MEHER-2026' }));
    },
    'POST /api/regions/{id}/submissions/{sid}/send-for-approval': async () => {
      outOfScope(await api('post', '/regions/REG-OROMIA/submissions/SUB-TEST/send-for-approval', 'AMHARA').send({}));
    },
    'POST /api/regions/{id}/submissions/{sid}/approve': async () => {
      outOfScope(await api('post', '/regions/REG-OROMIA/submissions/SUB-TEST/approve', 'AMHARA').send({ pin: PIN }));
    },
    'POST /api/regions/{id}/submissions/{sid}/return': async () => {
      outOfScope(await api('post', '/regions/REG-OROMIA/submissions/SUB-TEST/return', 'AMHARA').send({ comments: 'test' }));
    },
    'POST /api/regions/{id}/submissions/{sid}/withdraw': async () => {
      outOfScope(await api('post', '/regions/REG-OROMIA/submissions/SUB-TEST/withdraw', 'AMHARA').send({ reason: 'test' }));
    },
    'POST /api/regions/{id}/submissions/{sid}/manual-fallback': async () => {
      outOfScope(
        await api('post', '/regions/REG-OROMIA/submissions/SUB-TEST/manual-fallback', 'AMHARA').send({
          channel: 'OFFICIAL_COURIER',
          note: 'Scope test'
        })
      );
    },
    'POST /api/regions/{id}/submissions/{sid}/documents': async () => {
      outOfScope(
        await api('post', '/regions/REG-OROMIA/submissions/SUB-TEST/documents', 'AMHARA').send({
          documentType: 'SOIL_ANALYSIS'
        })
      );
    },
    'GET /api/regions/{id}/submissions/{sid}/documents': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/submissions/SUB-TEST/documents', 'AMHARA'));
    },
    'GET /api/regions/{id}/submissions': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/submissions', 'AMHARA'));
      expect((await api('get', '/regions/REG-OROMIA/submissions', 'OROMIA')).status).toBe(200);
    },
    'GET /api/regions/{id}/submissions/compare': async () => {
      outOfScope(await api('get', '/regions/REG-OROMIA/submissions/compare?from=1&to=2', 'AMHARA'));
    },

    'GET /api/quota/regions': async () => {
      expect((await api('get', '/quota/regions', 'AMHARA')).body.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
    },
    'GET /api/quota/adjustment-requests': async () => {
      expect((await api('get', '/quota/adjustment-requests', 'OROMIA')).body.some((r: any) => r.id === rec.request)).toBe(true);
      expect((await api('get', '/quota/adjustment-requests', 'AMHARA')).body.some((r: any) => r.id === rec.request)).toBe(false);
    },
    'GET /api/quota/adjustment-requests/stats': async () => {
      const amhara = (await api('get', '/quota/adjustment-requests/stats', 'AMHARA')).body;
      expect(amhara.byRegion.every((r: any) => r.regionId === 'REG-AMHARA')).toBe(true);
      expect(
        (await api('get', '/quota/adjustment-requests/stats', 'MOA')).body.byRegion.some((r: any) => r.regionId === 'REG-OROMIA')
      ).toBe(true);
    },
    'POST /api/quota/adjustment-requests': async () => {
      const r = await api('post', '/quota/adjustment-requests', 'AMHARA').send({
        direction: 'DECREASE',
        amountMT: 10,
        justificationType: 'NEW_IRRIGATION_SCHEME',
        justification: 'Scope test: own region only'
      });
      expect(r.status).toBe(201);
      expect(r.body.regionId).toBe('REG-AMHARA');
    },
    'POST /api/quota/adjustment-requests/{id}/appeal': async () => {
      outOfScope(
        await api('post', `/quota/adjustment-requests/${rec.request}/appeal`, 'AMHARA').send({ reason: 'Scope test appeal reason' })
      );
    },
    'GET /api/quota/allocations': async () => {
      const ids = (await api('get', '/quota/allocations', 'LUME')).body.map((a: any) => a.id);
      expect(ids).toEqual(expect.arrayContaining(['QA-OR-REGION', 'QA-OR-ESHEWA', 'QA-OR-LUME']));
      expect(ids).not.toContain('QA-OR-ADAMA');
      expect(ids).not.toContain('QA-OR-PC882');
      expect(ids).not.toContain('QA-AM-REGION');
    },
    'GET /api/quota/allocations/downward': async () => {
      const ids = (await api('get', '/quota/allocations/downward?regionId=REG-OROMIA', 'LUME')).body.map((a: any) => a.id);
      expect(ids).toContain('QA-OR-LUME');
      expect(ids).not.toContain('QA-OR-ADAMA');
      expect(ids).not.toContain('QA-OR-PC882');
    },
    'GET /api/quota/my-allocation': async () => {
      const units = (await api('get', '/quota/my-allocation', 'LUME')).body.map((a: any) => a.unitId);
      expect(units).toContain('WOR-OR-LUME');
      expect(units).not.toContain('WOR-OR-ADAMA');
    },
    'GET /api/quota/allocations/{id}': async () => {
      outOfScope(await api('get', '/quota/allocations/QA-OR-ADAMA', 'LUME'));
      outOfScope(await api('get', '/quota/allocations/QA-OR-PC882', 'LUME'));
      expect((await api('get', '/quota/allocations/QA-OR-ESHEWA', 'LUME')).status).toBe(200);
      expect((await api('get', '/quota/allocations/QA-OR-PC882', 'ADAMA')).status).toBe(200);
    },
    'GET /api/quota/allocations/{id}/recommendation': async () => {
      outOfScope(await api('get', '/quota/allocations/QA-OR-ADAMA/recommendation', 'LUME'));
      expect((await api('get', '/quota/allocations/QA-OR-ADAMA/recommendation', 'ADAMA')).status).toBe(200);
    },
    'POST /api/quota/allocations/{id}/children': async () => {
      outOfScope(
        await api('post', '/quota/allocations/QA-OR-ADAMA/children', 'LUME').send({
          unitId: 'KEB-02',
          recipientName: 'Scope Test',
          npsbMT: 1,
          ureaMT: 1,
          justification: 'Scope test'
        })
      );
    },
    'POST /api/quota/allocations/{id}/approve': async () => {
      outOfScope(await api('post', '/quota/allocations/QA-OR-PC882/approve', 'KOKA').send({ pin: PIN }));
    },
    'POST /api/quota/allocations/{id}/acknowledge': async () => {
      outOfScope(await api('post', '/quota/allocations/QA-OR-ADAMA/acknowledge', 'LUME'));
    },
    'PATCH /api/quota/allocations/{id}/delivery': async () => {
      outOfScope(await api('patch', '/quota/allocations/QA-OR-ADAMA/delivery', 'LUME').send({ receivedMT: 1 }));
    },
    'GET /api/quota/amendments': async () => {
      expect((await api('get', '/quota/amendments', 'ADAMA')).body.some((m: any) => m.id === rec.amendment)).toBe(true);
      expect((await api('get', '/quota/amendments', 'LUME')).body.some((m: any) => m.id === rec.amendment)).toBe(false);
    },
    'POST /api/quota/allocations/{id}/amendments': async () => {
      outOfScope(
        await api('post', '/quota/allocations/QA-OR-ADAMA/amendments', 'LUME').send({
          type: 'QUANTITY_REDUCTION',
          proposed: { npsbMT: 1 },
          justification: 'Scope test amendment'
        })
      );
    },
    'POST /api/quota/amendments/{id}/decide': async () => {
      outOfScope(await api('post', `/quota/amendments/${rec.amendment}/decide`, 'AMHARA').send({ approve: true, pin: PIN }));
    },
    'GET /api/quota/letters': async () => {
      expect((await api('get', '/quota/letters', 'AMHARA')).body.every((l: any) => l.regionId === 'REG-AMHARA')).toBe(true);
    },
    'GET /api/quota/letters/{id}': async () => {
      outOfScope(await api('get', `/quota/letters/${rec.oromiaLetter}`, 'AMHARA'));
      expect((await api('get', `/quota/letters/${rec.oromiaLetter}`, 'ADAMA')).status).toBe(200);
    },
    'GET /api/quota/letters/{id}/print': async () => {
      outOfScope(await api('get', `/quota/letters/${rec.oromiaLetter}/print`, 'AMHARA'));
    },
    'POST /api/quota/letters/{id}/acknowledge': async () => {
      outOfScope(await api('post', `/quota/letters/${rec.oromiaLetter}/acknowledge`, 'AMHARA'));
    },

    'GET /api/bootstrap': async () => {
      const lume = (await api('get', '/bootstrap', 'LUME')).body;
      expect(lume.farmerRegistry.every((f: any) => f.woredaId === 'WOR-OR-LUME')).toBe(true);
      expect(lume.regions.map((r: any) => r.id)).toEqual(['REG-OROMIA']);
      expect((await api('get', '/bootstrap', 'AMHARA')).body.regions.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
    },
    'GET /api/dashboard': async () => {
      const lumeFarmers = (await api('get', '/farmers', 'LUME')).body.length;
      expect((await api('get', '/dashboard', 'LUME')).body.widgets.farmers.total).toBe(lumeFarmers);
    },

    'GET /api/v1/admin-units/tree': async () => {
      expect((await api('get', '/v1/admin-units/tree', 'LUME')).body.map((u: any) => u.id)).toEqual(['WOR-OR-LUME']);
    },
    'GET /api/v1/admin-units/{id}': async () => {
      outOfScope(await api('get', '/v1/admin-units/KEB-01', 'LUME'));
      expect((await api('get', '/v1/admin-units/KEB-01', 'ADAMA')).status).toBe(200);
    },
    'GET /api/v1/admin-units/{id}/children': async () => {
      outOfScope(await api('get', '/v1/admin-units/WOR-OR-ADAMA/children', 'LUME'));
    },
    'POST /api/v1/admin-units': async () => {
      outOfScope(await api('post', '/v1/admin-units', 'LUME_UA').send({ type: 'PC', parentId: 'KEB-01', name: 'Lume admin in Adama' }));
      expect(
        (await api('post', '/v1/admin-units', 'ADAMA_UA').send({ type: 'PC', parentId: 'KEB-01', name: 'Adama admin in Adama' })).status
      ).toBe(201);
    },
    'PATCH /api/v1/admin-units/{id}': async () => {
      outOfScope(await api('patch', `/v1/admin-units/${rec.adamaPc}`, 'LUME_UA').send({ name: 'Renamed from Lume' }));
      expect((await api('patch', `/v1/admin-units/${rec.adamaPc}`, 'ADAMA_UA').send({ name: 'Renamed in Adama' })).status).toBe(200);
    },
    'POST /api/v1/admin-units/{id}/deactivate': async () => {
      outOfScope(await api('post', `/v1/admin-units/${rec.adamaPc}/deactivate`, 'LUME_UA').send({ reason: 'Not my area' }));
    },
    'POST /api/v1/admin-units/{id}/reactivate': async () => {
      outOfScope(await api('post', `/v1/admin-units/${rec.adamaPc}/reactivate`, 'LUME_UA'));
    },
    'POST /api/v1/admin-units/{id}/move': async () => {
      outOfScope(await api('post', `/v1/admin-units/${rec.adamaPc}/move`, 'LUME_UA').send({ parentId: 'WOR-OR-LUME' }));

      outOfScope(await api('post', `/v1/admin-units/${rec.adamaPc}/move`, 'ADAMA_UA').send({ parentId: 'WOR-OR-LUME' }));
    },
    'POST /api/v1/admin-units/import': async () => {
      const r = await api('post', '/v1/admin-units/import', 'LUME_UA')
        .field('dryRun', 'false')
        .attach('file', Buffer.from('type,name,parent\nPC,Lume import in Adama,KEB-01\n'), {
          filename: 'units.csv',
          contentType: 'text/csv'
        });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ applied: false, errors: 1 });
      expect(r.body.rows[0].message).toMatch(/outside your assigned administrative area/);
    },

    ...Object.fromEntries(
      ['/api', '/api/v1'].flatMap((base) => {
        const p = base.replace('/api', '');
        return [
          [
            `GET ${base}/alerts`,
            async () => {
              const ids = (who: string) => api('get', `${p}/alerts`, who).then((r) => r.body.map((a: any) => a.id));
              expect(await ids('LUME')).toContain(rec.kokaAlert);
              expect(await ids('ZONE')).toContain(rec.kokaAlert);
              const adama = await ids('ADAMA');
              expect(adama).not.toContain(rec.kokaAlert);
              expect(adama).not.toContain(rec.nationalAlert);
              expect(await ids('MOA')).toEqual(expect.arrayContaining([rec.kokaAlert, rec.nationalAlert]));
            }
          ],
          [
            `GET ${base}/alerts/summary`,
            async () => {
              const open = (await api('get', `${p}/alerts`, 'ADAMA')).body.filter((a: any) => !a.resolved).length;
              expect((await api('get', `${p}/alerts/summary`, 'ADAMA')).body.open).toBe(open);
              expect((await api('get', `${p}/alerts/summary`, 'MOA')).body.open).toBeGreaterThan(open);
            }
          ],
          [
            `GET ${base}/alerts/{id}`,
            async () => {
              outOfScope(await api('get', `${p}/alerts/${rec.kokaAlert}`, 'ADAMA'));
              outOfScope(await api('get', `${p}/alerts/${rec.nationalAlert}`, 'LUME'));
              expect((await api('get', `${p}/alerts/${rec.kokaAlert}`, 'LUME')).status).toBe(200);
            }
          ],
          [
            `POST ${base}/alerts/{id}/acknowledge`,
            async () => {
              outOfScope(await api('post', `${p}/alerts/${rec.kokaAlert}/acknowledge`, 'ADAMA'));
            }
          ],
          [
            `POST ${base}/alerts`,
            async () => {
              const body = { severity: 'LOW_BLUE', title: 'Scope test alert', category: 'Demand Anomaly' };
              outOfScope(await api('post', `${p}/alerts`, 'AMHARA').send({ ...body, unitId: 'REG-OROMIA' }));
              const own = await api('post', `${p}/alerts`, 'AMHARA').send(body);
              expect(own.status).toBe(201);
              expect(own.body.unitId).toBe('REG-AMHARA');
            }
          ]
        ];
      })
    ),

    'GET /api/national/summary': async () => {
      const s = (await api('get', '/national/summary', 'AMHARA')).body;
      expect(s.national.regions.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
      expect(s.national.grossNationalDemandMT).toBeGreaterThan(0);
      expect(s.demandDocument.content.regionalBreakdown.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
      expect((await api('get', '/national/summary', 'MOA')).body.national.regions).toHaveLength(14);
    },
    'GET /api/national/gross-demand': async () => {
      expect((await api('get', '/national/gross-demand', 'AMHARA')).body.regions.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
    },
    'GET /api/national/export': async () => {
      expect((await api('get', '/national/export', 'AMHARA')).body.regions.map((r: any) => r.id)).toEqual(['REG-AMHARA']);
      expect((await api('get', '/national/export?format=csv', 'AMHARA')).text).not.toMatch(/Oromia/);
    },
    'GET /api/national/documents': async () => {
      const docs = (await api('get', '/national/documents', 'AMHARA')).body;
      expect(docs.every((d: any) => (d.content.regionalBreakdown ?? []).every((r: any) => r.id === 'REG-AMHARA'))).toBe(true);
    },
    'GET /api/national/documents/latest': async () => {
      expect((await api('get', '/national/documents/latest', 'AMHARA')).body.content.regionalBreakdown.map((r: any) => r.id)).toEqual([
        'REG-AMHARA'
      ]);
    },
    'GET /api/national/documents/{id}': async () => {
      const id = (await api('get', '/national/documents/latest', 'MOA')).body.id;
      expect((await api('get', `/national/documents/${id}`, 'AMHARA')).body.content.regionalBreakdown.map((r: any) => r.id)).toEqual([
        'REG-AMHARA'
      ]);
    },

    'GET /api/integrations/logistics': async () => {
      const wh = (await api('get', '/integrations/logistics', 'AMHARA')).body.warehouseUtilization;
      expect(wh.every((w: any) => w.regionId === null || w.regionId === 'REG-AMHARA')).toBe(true);
      expect(
        (await api('get', '/integrations/logistics', 'MOA')).body.warehouseUtilization.some((w: any) => w.regionId === 'REG-OROMIA')
      ).toBe(true);
    },
    'GET /api/integrations/financials': async () => {
      expect((await api('get', '/integrations/financials', 'AMHARA')).body.creditArrearsByRegion.map((r: any) => r.regionId)).toEqual([
        'REG-AMHARA'
      ]);
      expect((await api('get', '/integrations/financials', 'MOA')).body.creditArrearsByRegion).toHaveLength(14);
    },

    'GET /api/reports/daily-summary/all': async () => {
      const recs = Object.values((await api('get', '/reports/daily-summary/all', 'AMHARA')).body.recordsByDate).flat() as any[];
      expect(recs.length).toBeGreaterThan(0);
      expect(recs.every((r) => r.regionId === 'amhara')).toBe(true);
    },
    'GET /api/reports/daily-summary': async () => {
      expect((await api('get', '/reports/daily-summary', 'AMHARA')).body.records.every((r: any) => r.regionId === 'amhara')).toBe(true);
      outOfScope(await api('get', '/reports/daily-summary?regionId=oromia', 'AMHARA'));
    },
    'GET /api/reports/daily-summary/export': async () => {
      const csv = (await api('get', '/reports/daily-summary/export', 'AMHARA')).text;
      expect(csv).toMatch(/Amhara/);
      expect(csv).not.toMatch(/Oromia/);
    },
    'GET /api/reports/regional/regions': async () => {
      expect((await api('get', '/reports/regional/regions', 'AMHARA')).body.map((r: any) => r.id)).toEqual(['amhara']);
    },
    'GET /api/reports/regional/lots': async () => {
      expect(Object.keys((await api('get', '/reports/regional/lots', 'AMHARA')).body)).toEqual(['amhara']);
      outOfScope(await api('get', '/reports/regional/lots?regionId=oromia', 'AMHARA'));
    },
    'GET /api/reports/regional/lots/{lotId}/dispatches': async () => {
      outOfScope(await api('get', `/reports/regional/lots/${rec.oromiaLot}/dispatches`, 'AMHARA'));
      expect((await api('get', `/reports/regional/lots/${rec.oromiaLot}/dispatches`, 'OROMIA')).status).toBe(200);
    },
    'GET /api/reports/regional/export': async () => {
      outOfScope(await api('get', '/reports/regional/export?regionId=oromia', 'AMHARA'));
    },

    'GET /api/v1/workflow/cases': async () => {
      expect((await api('get', '/v1/workflow/cases?entityType=WOREDA&entityId=WOR-OR-ADAMA', 'ADAMA')).body).toHaveLength(1);
      expect((await api('get', '/v1/workflow/cases?entityType=WOREDA&entityId=WOR-OR-ADAMA', 'LUME')).body).toEqual([]);
    },
    'GET /api/v1/workflow/cases/{id}': async () => {
      outOfScope(await api('get', `/v1/workflow/cases/${rec.case}`, 'LUME'));
      expect((await api('get', `/v1/workflow/cases/${rec.case}`, 'ZONE')).status).toBe(200);
    },
    'GET /api/v1/workflow/cases/{id}/available': async () => {
      outOfScope(await api('get', `/v1/workflow/cases/${rec.case}/available`, 'LUME'));
    },
    'POST /api/v1/workflow/cases/{id}/actions': async () => {
      outOfScope(await api('post', `/v1/workflow/cases/${rec.case}/actions`, 'LUME').send({ action: 'FORWARD', pin: PIN }));
    },
    'GET /api/v1/workflow/history': async () => {
      outOfScope(await api('get', '/v1/workflow/history?entityType=WOREDA&entityId=WOR-OR-ADAMA', 'LUME'));
      expect((await api('get', '/v1/workflow/history?entityType=WOREDA&entityId=WOR-OR-ADAMA', 'ADAMA')).status).toBe(200);
    }
  };

  for (const [route, run] of Object.entries(CASES)) it(route, run);

  it('Phase 3 Stage A: migration backfill row counts, uniqueness constraint, and season isolation', async () => {
    const ds = t.app.get(DataSource);
    const [subCount] = await ds.query('SELECT count(*)::int as n FROM demand_submissions');
    const [farmerDemandsCount] = await ds.query('SELECT count(*)::int as n FROM farmer_demands');
    const [lineCount] = await ds.query('SELECT count(*)::int as n FROM demand_lines');
    expect(subCount.n).toBeGreaterThan(0);
    expect(lineCount.n).toBe(farmerDemandsCount.n);

    const [sub] = await ds.query('SELECT farmer_id, season_id FROM demand_submissions LIMIT 1');
    await expect(
      ds.query('INSERT INTO demand_submissions (id, farmer_id, season_id, admin_unit_id, status) VALUES ($1, $2, $3, $4, $5)', [
        'SUB-DUP-TEST',
        sub.farmer_id,
        sub.season_id,
        'KEB-01',
        'DRAFT'
      ])
    ).rejects.toThrow();

    const belg = (await ds.query("SELECT id FROM seasons WHERE type = 'BELG' LIMIT 1"))[0];
    if (belg) {
      const belgSubId = `SUB-BELG-${sub.farmer_id}`;
      await ds.query('INSERT INTO demand_submissions (id, farmer_id, season_id, admin_unit_id, status) VALUES ($1, $2, $3, $4, $5)', [
        belgSubId,
        sub.farmer_id,
        belg.id,
        'KEB-01',
        'DRAFT'
      ]);
      const farmerSubs = await ds.query('SELECT season_id FROM demand_submissions WHERE farmer_id = $1', [sub.farmer_id]);
      expect(farmerSubs.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('every route of the scoped modules has a scope case or a written exemption', () => {
    const doc = buildOpenApiDocument(t.app);
    const routes = Object.entries(doc.paths)
      .flatMap(([path, ops]) => Object.keys(ops as object).map((method) => `${method.toUpperCase()} ${path}`))
      .filter((r) => SCOPED.test(r.split(' ')[1]));
    expect(routes.length).toBeGreaterThan(50);
    const covered = new Set([...Object.keys(CASES), ...Object.keys(EXEMPT)]);
    expect(routes.filter((r) => !covered.has(r))).toEqual([]);
    expect([...covered].filter((r) => !routes.includes(r))).toEqual([]);
  });
});
