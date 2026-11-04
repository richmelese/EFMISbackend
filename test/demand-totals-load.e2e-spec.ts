// Phase 5 Stage C load test (run on request: LOAD_TEST=1 npm run test:e2e -- demand-totals-load). On the seeded test
// database it adds 2,000 kebeles, 500,000 farmers and 1,000,000 approved demand lines, then checks the targets of
// REQ-INT-006 / REQ-1.2-001: rebuild < 30 s, drill-down < 2 s per level and < 5 s for the full path, and an approval's
// event update stays fast.
import { DataSource } from 'typeorm';
import { TotalsService } from '../src/modules/aggregation/totals.service';
import { startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
const KEBELES = 2_000;
const FARMERS = 500_000; // two lines each: 1,000,000 demand lines

const run = process.env.LOAD_TEST ? describe : describe.skip;

run('Demand totals under load (1 million demand lines)', () => {
  let t: TestApi;
  let ds: DataSource;
  let totals: TotalsService;
  let token: string;
  const timings: Record<string, number> = {};
  const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    const r = await fn();
    timings[label] = Date.now() - t0;
    return r;
  };

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    totals = t.app.get(TotalsService);
    token = await t.loginAs('MOA');
    await timed('generate data', async () => {
      // kebeles spread over every seeded woreda
      await ds.query(
        `INSERT INTO admin_units (id, type, parent_id, name, path, active, sort)
         SELECT 'LT-KEB-' || n, 'KEBELE', w.id, 'Load kebele ' || n, (w.path::text || '.LT_KEB_' || n)::ltree, true, 1000 + n
         FROM generate_series(1, $1) n
         JOIN LATERAL (SELECT id, path FROM admin_units WHERE type = 'WOREDA' ORDER BY id OFFSET (n % (SELECT count(*) FROM admin_units WHERE type = 'WOREDA')) LIMIT 1) w ON true`,
        [KEBELES]
      );
      await ds.query(
        `INSERT INTO farmers (id, name, phone, region_id, woreda_id, kebele_id, region, woreda, kebele, version, admin_unit_id)
         SELECT 'LT-F-' || n, 'Load farmer ' || n, '0911000000', f.region_id, f.woreda_id, f.kebele_id, f.region, f.woreda, f.kebele, 1, 'LT-KEB-' || (1 + n % $2)
         FROM generate_series(1, $1) n, (SELECT * FROM farmers WHERE id = 'FARM-2026-04821') f`,
        [FARMERS, KEBELES]
      );
      await ds.query(
        `INSERT INTO demand_submissions (id, farmer_id, season_id, admin_unit_id, status)
         SELECT 'LT-S-' || n, 'LT-F-' || n, $2, 'LT-KEB-' || (1 + n % $3), CASE WHEN n % 10 = 0 THEN 'SUBMITTED' ELSE 'KEBELE_APPROVED' END
         FROM generate_series(1, $1) n`,
        [FARMERS, SEASON, KEBELES]
      );
      await ds.query(
        `INSERT INTO demand_lines (id, submission_id, fertilizer_type, requested_qtl, recommended_qtl, approved_qtl, status)
         SELECT 'LT-S-' || n || '-' || t.type, 'LT-S-' || n, t.type, t.qtl, t.qtl, CASE WHEN n % 10 = 0 THEN NULL ELSE t.qtl END, CASE WHEN n % 10 = 0 THEN NULL ELSE 'APPROVED' END
         FROM generate_series(1, $1) n CROSS JOIN (VALUES ('NPS_B', 2.0), ('UREA', 2.4)) AS t(type, qtl)`,
        [FARMERS]
      );
      await ds.query('ANALYZE');
    });
  }, 600_000);

  afterAll(async () => {
    console.log(`Load test timings (ms): ${JSON.stringify(timings, null, 2)}`);
    await t.close();
  });

  it('rebuilds a season of 1 million demand lines in under 30 s', async () => {
    const check = await timed('rebuild', () => totals.rebuild(SEASON));
    expect(timings.rebuild).toBeLessThan(30_000);
    expect(check.rowCount).toBeGreaterThan(KEBELES);
    const [et] = await ds.query(`SELECT quintals FROM demand_totals WHERE season_id = $1 AND unit_id = 'ET' AND stage = 'KEBELE_APPROVED' AND fertilizer_type = 'ALL'`, [SEASON]);
    // 90 % of the generated requests approved at 4.4 qtl, plus the seeded ones
    expect(Number(et.quintals)).toBeGreaterThanOrEqual(FARMERS * 0.9 * 4.4);
  }, 120_000);

  it('drills from National to a farmer in under 2 s per level and 5 s in all', async () => {
    const levels: Array<[string, string]> = [['NATIONAL', ''], ['REGION', 'REG-OROMIA'], ['ZONE', 'ZONE-OR-ESHEWA'], ['WOREDA', 'WOR-OR-ADAMA']];
    const woreda = (await t.call('get', `/aggregation/drilldown?level=WOREDA&id=WOR-OR-ADAMA&seasonId=${SEASON}`, token)).body;
    const kebele = woreda.children.filter((c: any) => c.id.startsWith('LT-KEB-')).sort((a: any, b: any) => b.farmers - a.farmers)[0];
    levels.push(['KEBELE', kebele.id]);
    let total = 0;
    for (const [level, id] of levels) {
      const t0 = Date.now();
      const r = await t.call('get', `/aggregation/drilldown?level=${level}&seasonId=${SEASON}${id ? `&id=${id}` : ''}&pageSize=200`, token);
      const ms = Date.now() - t0;
      timings[`drilldown ${level}`] = ms;
      total += ms;
      expect(r.status).toBe(200);
      expect(ms).toBeLessThan(2_000);
    }
    timings['drilldown full path'] = total;
    expect(total).toBeLessThan(5_000);
  }, 60_000);

  it('keeps an approval’s event update fast on a large kebele', async () => {
    await timed('refresh one kebele', () => totals.refresh('KEBELE_APPROVED', SEASON, 'LT-KEB-1'));
    expect(timings['refresh one kebele']).toBeLessThan(1_000);
  });
});
