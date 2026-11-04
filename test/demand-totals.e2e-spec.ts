// Phase 5 Stage C: real demand totals. Every unit's total equals the sum of the approved demand under it, at every
// stage, after each kind of change (kebele approval, woreda / zone decision, return, farmer deletion); the nightly
// rebuild reconciles; the drill-down and the reconciliation report read the totals.
import ExcelJS from 'exceljs';
import { DataSource } from 'typeorm';
import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { TotalsService } from '../src/modules/aggregation/totals.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
/** Wonji Gefersa and every unit above it */
const CHAIN = ['KEB-01', 'WOR-OR-ADAMA', 'ZONE-OR-ESHEWA', 'REG-OROMIA', 'ET'];
const K1 = packageId(SEASON, 'KEB-01', 1);
const W1 = packageId(SEASON, 'WOR-OR-ADAMA', 1);
const W2 = packageId(SEASON, 'WOR-OR-ADAMA', 2);
const Z1 = packageId(SEASON, 'ZONE-OR-ESHEWA', 1);

describe('Demand totals, reconciliation and drill-down (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let totals: TotalsService;
  const tok: Record<string, string> = {};
  const farmer: Record<'approved' | 'partial' | 'returned' | 'rejected' | 'pending' | 'deleted', string> = {} as any;

  const api = (method: 'get' | 'post' | 'delete', url: string, who: string) => t.call(method, url, tok[who]);
  const stored = async (unitId: string, stage = 'KEBELE_APPROVED', type = 'ALL') => {
    const [r] = await ds.query(
      `SELECT quintals, farmer_count FROM demand_totals WHERE season_id = $1 AND unit_id = $2 AND stage = $3 AND fertilizer_type = $4`,
      [SEASON, unitId, stage, type]
    );
    return { qtl: Number(r?.quintals ?? 0), farmers: r?.farmer_count ?? 0 };
  };
  /** What the totals must be: the approved quantities under the unit, computed from the requests themselves */
  const approvedUnder = async (unitId: string) => {
    const [r] = await ds.query(
      `SELECT COALESCE(SUM(dl.approved_qtl), 0) AS qtl, count(DISTINCT ds.farmer_id)::int AS farmers
       FROM demand_submissions ds JOIN demand_lines dl ON dl.submission_id = ds.id AND dl.status IS DISTINCT FROM 'REVISION_REQUESTED'
       JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
       JOIN admin_units u ON u.id = ds.admin_unit_id AND u.path <@ (SELECT path FROM admin_units WHERE id = $2)
       WHERE ds.season_id = $1 AND ds.status = 'KEBELE_APPROVED'`,
      [SEASON, unitId]
    );
    return { qtl: Number(r.qtl), farmers: r.farmers };
  };
  const chainTotals = async (stage = 'KEBELE_APPROVED') => Promise.all(CHAIN.map(u => stored(u, stage)));
  const expectChainEqualsRequests = async () => {
    for (const u of CHAIN) {
      const [s, a] = [await stored(u), await approvedUnder(u)];
      expect({ unit: u, qtl: s.qtl, farmers: s.farmers }).toEqual({ unit: u, qtl: a.qtl, farmers: a.farmers });
    }
  };
  const register = async (name: string) => {
    const r = await api('post', '/farmers', 'DA').send({
      firstName: 'Totals', lastName: name, phone: '0911223377', landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-6)}-2026`,
      farmSizeHa: 2, landTenure: 'Owner', reqNpsb: 2, reqUrea: 2.4, consent: true
    });
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  const review = (farmerId: string, body: object) =>
    api('post', `/reviews/kebele/submissions/${submissionId(SEASON, farmerId)}/review`, 'WONJI').send(body);

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    totals = t.app.get(TotalsService);
    for (const [k, email] of Object.entries({
      DA: SEED_USERS.DA_WONJI, WONJI: SEED_USERS.WONJI_KEBELE, ADAMA: SEED_USERS.ADAMA_WOREDA, LUME: SEED_USERS.LUME_WOREDA,
      ZONE: SEED_USERS.EAST_SHEWA_ZONE, AMHARA: SEED_USERS.AMHARA_REGION
    })) tok[k] = await t.loginAsUser(email);
    tok.MOA = await t.loginAs('MOA');
    for (const k of Object.keys({ approved: 1, partial: 1, returned: 1, rejected: 1, pending: 1, deleted: 1 }) as Array<keyof typeof farmer>) {
      farmer[k] = await register(k);
    }
  });

  afterAll(() => t.close());

  it('the seeded totals equal the approved demand at every level', async () => {
    expect((await stored('KEB-01')).qtl).toBeGreaterThan(0);
    await expectChainEqualsRequests();
  });

  it('a kebele approval adds to the kebele and every unit above it; other decisions add nothing', async () => {
    const before = await chainTotals();
    expect((await review(farmer.partial, {
      action: 'PARTIAL_APPROVE', pin: DEMO_PIN, comments: 'Urea to recheck',
      lines: [{ fertilizerType: 'NPS_B', decision: 'APPROVE' }, { fertilizerType: 'UREA', decision: 'REVISION' }]
    })).status).toBe(200);
    expect((await review(farmer.returned, { action: 'REQUEST_REVISION', comments: 'Check the farm size' })).status).toBe(200);
    expect((await review(farmer.rejected, { action: 'REJECT', comments: 'Not of this kebele' })).status).toBe(200);
    expect(await chainTotals()).toEqual(before);

    expect((await review(farmer.approved, { action: 'APPROVE', pin: DEMO_PIN })).status).toBe(200);
    const after = await chainTotals();
    after.forEach((a, i) => expect({ qtl: a.qtl, farmers: a.farmers }).toEqual({ qtl: before[i].qtl + 4.4, farmers: before[i].farmers + 1 }));
    expect((await stored('KEB-01', 'KEBELE_APPROVED', 'UREA')).qtl).toBeGreaterThanOrEqual(2.4);
    await expectChainEqualsRequests();
  });

  it('a deleted farmer’s approved request leaves the totals', async () => {
    expect((await review(farmer.deleted, { action: 'APPROVE', pin: DEMO_PIN })).status).toBe(200);
    const before = await chainTotals();
    // a farmer approved for this season but pending for the next one can be deleted
    await ds.query(`UPDATE farmers SET approval_level = 'Pending Kebele Review' WHERE id = $1`, [farmer.deleted]);
    expect((await api('delete', `/farmers/${farmer.deleted}`, 'DA').send({ reason: 'Registered twice' })).status).toBe(200);
    const after = await chainTotals();
    after.forEach((a, i) => expect({ qtl: a.qtl, farmers: a.farmers }).toEqual({ qtl: before[i].qtl - 4.4, farmers: before[i].farmers - 1 }));
    await expectChainEqualsRequests();
  });

  it('woreda approval, zone return and zone approval move the package quantities between stages', async () => {
    expect((await api('post', `/reviews/packages/${K1}/submit`, 'WONJI').send({ pin: DEMO_PIN })).status).toBe(200);
    const k1 = (await api('get', `/reviews/packages/${K1}`, 'ADAMA')).body;
    expect((await stored('KEB-01', 'WOREDA_APPROVED')).qtl).toBe(0);

    // the woreda adjusts Urea, then approves: WOREDA_APPROVED carries the adjusted quantity, at every level
    const urea = k1.lines.find((l: any) => l.fertilizerType === 'UREA').finalQtl;
    expect((await api('post', `/reviews/packages/${W1}/adjustments`, 'ADAMA')
      .send({ memberPackageId: K1, fertilizerType: 'UREA', newQtl: urea - 2, justification: 'Flooding in the lowland plots' })).status).toBe(201);
    expect((await api('post', `/reviews/packages/${W1}/decision`, 'ADAMA').send({ action: 'APPROVE', pin: DEMO_PIN })).body.forwarded).toBe(true);
    const finalQtl = Math.round((k1.totalFinalQtl - 2) * 100) / 100;
    for (const u of CHAIN) expect({ u, ...(await stored(u, 'WOREDA_APPROVED')) }).toEqual({ u, qtl: finalQtl, farmers: k1.memberCount });
    expect((await stored('KEB-01', 'WOREDA_APPROVED', 'UREA')).qtl).toBe(Math.round((urea - 2) * 100) / 100);
    // KEBELE_APPROVED is what the kebele approved, not what the woreda adjusted
    await expectChainEqualsRequests();

    // the zone returns the woreda package: its kebele packages are back in review, so out of WOREDA_APPROVED
    expect((await api('post', `/reviews/packages/${Z1}/decision`, 'ZONE').send({ action: 'RETURN', comments: 'Recheck Urea' })).status).toBe(200);
    for (const u of CHAIN) expect((await stored(u, 'WOREDA_APPROVED')).qtl).toBe(0);

    // the woreda approves again, the zone approves: ZONE_APPROVED from the woreda up (none at the kebele)
    expect((await api('post', `/reviews/packages/${W2}/decision`, 'ADAMA').send({ action: 'APPROVE', pin: DEMO_PIN })).body.forwarded).toBe(true);
    expect((await api('post', `/reviews/packages/${Z1}/decision`, 'ZONE').send({ action: 'APPROVE', pin: DEMO_PIN })).body.forwarded).toBe(true);
    for (const u of CHAIN.slice(1)) expect({ u, ...(await stored(u, 'ZONE_APPROVED')) }).toEqual({ u, qtl: finalQtl, farmers: k1.memberCount });
    expect((await stored('KEB-01', 'ZONE_APPROVED')).qtl).toBe(0);
  });

  it('the rebuild equals the event-maintained totals; an injected difference is reported, corrected and alerted', async () => {
    const clean = await totals.rebuild(SEASON);
    expect(clean.differenceCount).toBe(0);
    expect(clean.rowCount).toBeGreaterThan(0);

    const before = await stored('KEB-01');
    await ds.query(
      `UPDATE demand_totals SET quintals = quintals + 5 WHERE season_id = $1 AND unit_id = 'KEB-01' AND stage = 'KEBELE_APPROVED' AND fertilizer_type = 'ALL'`, [SEASON]
    );
    const check = await totals.rebuild(SEASON);
    expect(check.differenceCount).toBe(1);
    expect(check.differences[0]).toMatchObject({ unitId: 'KEB-01', stage: 'KEBELE_APPROVED', fertilizerType: 'ALL', storedQtl: before.qtl + 5, recomputedQtl: before.qtl });
    expect(await stored('KEB-01')).toEqual(before);
    expect(await ds.query(`SELECT 1 FROM alerts WHERE dedupe_key = $1`, [`TOTALS-MISMATCH-${SEASON}-${check.id}`])).toHaveLength(1);

    // the reconciliation report shows the difference inside Adama, not to Lume
    const adama = (await api('get', `/aggregation/reconciliation?unitId=WOR-OR-ADAMA&seasonId=${SEASON}`, 'ADAMA')).body;
    expect(adama.lastCheck).toMatchObject({ differenceCount: 1, differences: [expect.objectContaining({ unitId: 'KEB-01' })] });
    const lume = (await api('get', `/aggregation/reconciliation?unitId=WOR-OR-LUME&seasonId=${SEASON}`, 'LUME')).body;
    expect(lume.lastCheck.differences).toEqual([]);
  });

  it('the reconciliation report lists what the totals include and leave out', async () => {
    const r = (await api('get', `/aggregation/reconciliation?unitId=KEB-01&seasonId=${SEASON}`, 'WONJI')).body;
    expect(r.matches).toBe(true);
    expect(r.included.approvedQtl).toBe(r.totalQtl);
    const reasons = Object.fromEntries(r.excluded.map((g: any) => [g.reason, g]));
    expect(Object.keys(reasons)).toEqual(expect.arrayContaining(['FARMER_DELETED', 'PARTIALLY_APPROVED', 'REJECTED', 'REVISION_REQUESTED', 'SUBMITTED']));
    expect(reasons.PARTIALLY_APPROVED.approvedQtl).toBe(2); // the approved NPS_B line, not counted
    expect(reasons.FARMER_DELETED.requests).toBe(1);
  });

  it('drill-down National → Farmer from the totals, limited to the officer’s branch', async () => {
    const ms = async (url: string, who: string) => {
      const t0 = Date.now();
      const r = await api('get', url, who);
      expect(r.status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(2000);
      return r.body;
    };
    const national = await ms(`/aggregation/drilldown?level=NATIONAL&seasonId=${SEASON}`, 'MOA');
    expect(national).toMatchObject({ level: 'NATIONAL', unit: { id: 'ET' }, breadcrumb: [{ level: 'NATIONAL', id: 'ET' }], childLevel: 'UNIT' });
    expect(national.children.length).toBe(7);
    expect(national.totals.quintals).toBe((await stored('ET')).qtl);
    // the children add up to the unit
    expect(national.children.reduce((s: number, c: any) => s + c.quintals, 0)).toBeCloseTo(national.totals.quintals, 2);
    expect(national.children.find((c: any) => c.id === 'REG-OROMIA')).toMatchObject({ stage: 'ZONE_APPROVED', hasChildren: true });

    // a woreda officer sees their own branch only, at every level above them
    // … and opens on their own woreda, not the national total (which includes other regions)
    const start = await ms(`/aggregation/drilldown?level=NATIONAL&seasonId=${SEASON}`, 'ADAMA');
    expect(start.unit.id).toBe('WOR-OR-ADAMA');
    expect(start.breadcrumb.map((b: any) => b.id)).toEqual(['ET', 'REG-OROMIA', 'ZONE-OR-ESHEWA', 'WOR-OR-ADAMA']);
    expect((await ms(`/aggregation/drilldown?level=ZONE&id=ZONE-OR-ESHEWA&seasonId=${SEASON}`, 'ADAMA')).children.map((c: any) => c.id)).toEqual(['WOR-OR-ADAMA']);
    const woreda = await ms(`/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA&seasonId=${SEASON}&stage=WOREDA_APPROVED`, 'ADAMA');
    expect(woreda.breadcrumb.map((b: any) => b.id)).toEqual(['ET', 'REG-OROMIA', 'ZONE-OR-ESHEWA', 'WOR-OR-ADAMA']);
    expect(woreda.children.find((c: any) => c.id === 'KEB-01')).toMatchObject({ quintals: (await stored('KEB-01', 'WOREDA_APPROVED')).qtl, stage: 'WOREDA_APPROVED' });

    // fertilizer filter
    const urea = await ms(`/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA&seasonId=${SEASON}&type=UREA`, 'ADAMA');
    expect(urea.totals.quintals).toBe((await stored('WOR-OR-ADAMA', 'KEBELE_APPROVED', 'UREA')).qtl);

    // farmer level: every request of the season, only the approved ones counted, paginated
    const kebele = await ms(`/aggregation/drilldown?level=KEBELE&id=KEB-01&seasonId=${SEASON}&pageSize=50`, 'ADAMA');
    expect(kebele).toMatchObject({ childLevel: 'FARMER', page: 1, pageSize: 50 });
    expect(kebele.totalChildren).toBeGreaterThanOrEqual(6);
    const row = (id: string) => kebele.children.find((c: any) => c.id === id);
    expect(row(farmer.approved)).toMatchObject({ counted: true, quintals: 4.4, status: 'KEBELE_APPROVED' });
    expect(row(farmer.pending)).toMatchObject({ counted: false, quintals: 0, status: 'SUBMITTED', requestedQtl: 4.4 });
    expect(row(farmer.deleted)).toBeUndefined();
    const counted = kebele.children.filter((c: any) => c.counted).reduce((s: number, c: any) => s + c.quintals, 0);
    expect(counted).toBeCloseTo(kebele.totals.quintals, 2);

    // decision #4 and data segmentation
    expect((await api('get', `/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA`, 'LUME')).status).toBe(403);
    const amhara = (await api('get', `/aggregation/drilldown?level=NATIONAL`, 'AMHARA')).body; // a regional officer opens on the region
    expect(amhara.unit.id).toBe('REG-AMHARA');
    expect(amhara.children.every((c: any) => c.id.startsWith('ZONE-AM-'))).toBe(true);
    // and cannot open another region's woreda
    expect((await api('get', `/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA`, 'AMHARA')).status).toBe(403);
  });

  it('every drill-down level exports as Excel, CSV and PDF with its details; the Excel matches the screen', async () => {
    const screenRows = (await api('get', `/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA&seasonId=${SEASON}`, 'ADAMA')).body;
    const xlsx = await api('get', `/aggregation/export?format=xlsx&level=WOREDA&id=WOR-OR-ADAMA&seasonId=${SEASON}`, 'ADAMA')
      .buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx.body as any);
    expect(wb.worksheets.map(w => w.name)).toEqual(['Totals', 'Next level', 'Export']);
    const totalsAll = wb.getWorksheet('Totals')!.getSheetValues().find((r: any) => r && r[1] === 'All') as any[];
    expect(totalsAll[2]).toBe(screenRows.totals.quintals);
    const children = wb.getWorksheet('Next level')!.getSheetValues().slice(2).filter(Boolean) as any[][];
    expect(children.map(r => [r[1], r[4]])).toEqual(screenRows.children.map((c: any) => [c.id, c.quintals]));
    const info = (wb.getWorksheet('Export')!.getSheetValues() as any[][]).filter(Boolean).map(r => r[1]);
    expect(info).toEqual(expect.arrayContaining(['Generated by', 'Generated at', 'Filters', 'Definitions', 'KEBELE_APPROVED']));

    const csv = await api('get', `/aggregation/export?format=csv&level=KEBELE&id=KEB-01&seasonId=${SEASON}`, 'ADAMA');
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/Farmer ID,Farmer,Request,Status,Counted/);
    expect(csv.text).toMatch(/Definition: Quantities/);
    const pdf = await api('get', `/aggregation/export?format=pdf&level=NATIONAL&seasonId=${SEASON}`, 'MOA')
      .buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(await ds.query(`SELECT 1 FROM audit_log WHERE action = 'DATA_EXPORT' AND target = 'AGGREGATION/WOREDA/WOR-OR-ADAMA'`)).toHaveLength(1);
    expect((await api('get', `/aggregation/export?format=xlsx&level=WOREDA&id=WOR-OR-ADAMA`, 'LUME')).status).toBe(403);
  });

  it('a package exports with its members and adjustments', async () => {
    // revision 1 of the woreda package: where the Urea adjustment was made
    const csv = await api('get', `/reviews/packages/${W1}/export?format=csv`, 'ADAMA');
    expect(csv.status).toBe(200);
    const blocks = csv.text.replace(/^\uFEFF/, '').split('\n\n').map(b => b.split('\n')[0]);
    expect(blocks).toEqual(['Totals', 'Members', 'Adjustments', 'Export']);
    expect(csv.text).toMatch(/Flooding in the lowland plots/);
    expect(await ds.query(`SELECT 1 FROM audit_log WHERE action = 'DATA_EXPORT' AND target = $1`, [`DEMAND_PACKAGE/${W1}`])).toHaveLength(1);
  });
});
