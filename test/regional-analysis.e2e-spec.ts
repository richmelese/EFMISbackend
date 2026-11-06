import { DataSource } from 'typeorm';
import { ALL_TYPES } from '../src/modules/aggregation/entities/demand-total.entity';
import { NsisAdapter } from '../src/modules/external/nsis/nsis.adapter';
import { packageId } from '../src/modules/reviews/packages/entities/demand-package.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

const SEASON = 'MEHER-2026';
const REGION = 'REG-OROMIA';
const ZONES = ['ZONE-OR-ESHEWA', 'ZONE-OR-ARSI', 'ZONE-OR-WESTSHEWA'];

describe('Regional analysis: soil overlay, trends and expert alerts (Stage C e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};
  const api = (method: 'get' | 'post', url: string, who: string) => t.call(method, url, tok[who]);

  const setTotal = (seasonId: string, unitId: string, type: string, quintals: number) =>
    ds.query(
      `INSERT INTO demand_totals (season_id, unit_id, stage, fertilizer_type, unit_type, parent_unit_id, quintals, farmer_count)
       VALUES ($1, $2, 'REGION_APPROVED', $3, 'ZONE', 'REG-OROMIA', $4, 10)
       ON CONFLICT (season_id, unit_id, stage, fertilizer_type) DO UPDATE SET quintals = EXCLUDED.quintals`,
      [seasonId, unitId, type, quintals]
    );
  const setSoil = (unitId: string, over: Record<string, number | string> = {}) =>
    ds.query(
      `INSERT INTO nsis_soil_cache (id, unit_id, unit_type, n_deficiency_pct, p_deficiency_pct, s_deficiency_pct, b_deficiency_pct, zn_deficiency_pct,
         k_deficiency_pct, acidic_area_pct, avg_ph, organic_matter_pct, recommended_npsb_kg_ha, recommended_urea_kg_ha, confidence, soil_cores, data_version, fetched_at)
       VALUES ($1, $1, 'ZONE', 60, $2, 40, 30, 20, 5, $3, 5.6, 2, 100, 100, 'HIGH', $4, 'NSIS-TEST', now())
       ON CONFLICT (unit_id) DO UPDATE SET p_deficiency_pct = EXCLUDED.p_deficiency_pct, acidic_area_pct = EXCLUDED.acidic_area_pct, soil_cores = EXCLUDED.soil_cores`,
      [unitId, over.p ?? 50, over.acid ?? 10, over.cores ?? 250]
    );
  const evaluate = (who = 'OROMIA_EXPERT') => api('post', `/regions/${REGION}/alerts/evaluate`, who).send({ seasonId: SEASON });
  const regionalAlerts = () => ds.query(`SELECT * FROM alerts WHERE source_type = 'REGIONAL_ANALYSIS' ORDER BY id`);

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    tok.OROMIA_EXPERT = await t.loginAsUser(SEED_USERS.OROMIA_EXPERT);
    tok.OROMIA_HEAD = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
    tok.AMHARA_EXPERT = await t.loginAsUser(SEED_USERS.AMHARA_EXPERT);
    tok.DA = await t.loginAsUser(SEED_USERS.DA_WONJI);

    for (const y of [2023, 2024, 2025]) {
      await ds.query(
        `INSERT INTO seasons (id, name, type, year, starts_on, ends_on, collection_deadline, status, is_current)
         VALUES ($1, $2, 'MEHER', $3, $4, $5, $6, 'CLOSED', false) ON CONFLICT DO NOTHING`,
        [`MEHER-${y}`, `Meher ${y}`, y, `${y}-06-01`, `${y}-10-31`, `${y}-05-31`]
      );
    }
  });
  afterAll(() => t.close());

  describe('soil overlay', () => {
    beforeAll(async () => {
      // One farmer with a 10 ha farm, in kebele -> woreda -> zone packages that are all approved
      const [f] = await ds.query(
        `SELECT f.id, f.kebele_id, f.woreda_id, ds.id AS submission_id FROM farmers f
         JOIN farms fm ON fm.farmer_id = f.id AND fm.active JOIN demand_submissions ds ON ds.farmer_id = f.id AND ds.season_id = $1
         WHERE f.zone_id = 'ZONE-OR-ESHEWA' AND NOT f.deleted LIMIT 1`,
        [SEASON]
      );
      await ds.query(`UPDATE farms SET size_ha = 10 WHERE farmer_id = $1 AND active`, [f.id]);
      await ds.query(`UPDATE farms SET active = false WHERE farmer_id = $1 AND active AND ctid NOT IN (SELECT ctid FROM farms WHERE farmer_id = $1 AND active LIMIT 1)`, [f.id]);
      const [k, w, z] = [packageId(SEASON, f.kebele_id, 9), packageId(SEASON, f.woreda_id, 9), packageId(SEASON, 'ZONE-OR-ESHEWA', 9)];
      for (const [id, type, unit] of [[k, 'KEBELE', f.kebele_id], [w, 'WOREDA', f.woreda_id], [z, 'ZONE', 'ZONE-OR-ESHEWA']]) {
        await ds.query(`INSERT INTO demand_packages (id, unit_type, admin_unit_id, season_id, revision, status) VALUES ($1, $2, $3, $4, 9, 'APPROVED')`, [id, type, unit, SEASON]);
      }
      await ds.query(`INSERT INTO demand_package_members (package_id, farmer_id, submission_id) VALUES ($1, $2, $3)`, [k, f.id, f.submission_id]);
      await ds.query(`INSERT INTO demand_package_members (package_id, child_package_id) VALUES ($1, $2), ($3, $4)`, [w, k, z, w]);
      await setTotal(SEASON, 'ZONE-OR-ESHEWA', ALL_TYPES, 40);
      await setTotal(SEASON, 'ZONE-OR-ESHEWA', 'NPSB', 25);
      await setTotal(SEASON, 'ZONE-OR-ESHEWA', 'UREA', 15);
      await setSoil('ZONE-OR-ESHEWA', { p: 80, acid: 45 });
    });

    it('compares demand with NSIS need per zone: 40 qtl against (100+100) kg/ha x 10 ha = 20 qtl', async () => {
      const r = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}&layer=P_DEFICIENCY&level=zone`, 'OROMIA_EXPERT');
      expect(r.status).toBe(200);
      expect(r.body.units.map((u: any) => u.unitId).sort()).toEqual([...ZONES].sort());
      const z = r.body.units.find((u: any) => u.unitId === 'ZONE-OR-ESHEWA');
      expect(z).toMatchObject({ demandQtl: 40, farmAreaHa: 10, soilNeedQtl: 20, differencePct: 100, flagged: true, suggestion: 'DECREASE', confidence: 'HIGH', layerValue: 80 });
      expect(z.byType.NPSB).toEqual({ demandQtl: 25, needQtl: 10 });
      expect(z.hotspot).toBe(true);
      expect(r.body.ranking[0]).toBe('ZONE-OR-ESHEWA');
    });

    it('DEMAND_VS_SOIL layer returns the difference; woreda level lists woredas; unknown layer is rejected', async () => {
      const r = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}&layer=DEMAND_VS_SOIL`, 'OROMIA_EXPERT');
      expect(r.body.units.find((u: any) => u.unitId === 'ZONE-OR-ESHEWA').layerValue).toBe(100);
      const w = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}&level=woreda`, 'OROMIA_EXPERT');
      expect(w.status).toBe(200);
      expect(w.body.units.length).toBeGreaterThan(0);
      expect(w.body.units.every((u: any) => !ZONES.includes(u.unitId))).toBe(true);
      expect((await api('get', `/regions/${REGION}/soil-overlay?layer=NOPE`, 'OROMIA_EXPERT')).status).toBe(400);
    });

    it('confidence follows the soil sample count and a zone with no soil need has no difference', async () => {
      await setSoil('ZONE-OR-ARSI', { cores: 60 });
      const r = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}`, 'OROMIA_EXPERT');
      const arsi = r.body.units.find((u: any) => u.unitId === 'ZONE-OR-ARSI');
      expect(arsi.confidence).toBe('LOW');
      expect(arsi.differencePct).toBeNull(); // no approved farm area, so no need can be computed
      expect(arsi.flagged).toBe(false);
    });

    it('NSIS down: the cached answer is served with its source and an Integration alert is raised', async () => {
      const spy = jest.spyOn(t.app.get(NsisAdapter), 'getProfile').mockRejectedValue(new Error('NSIS timeout'));
      try {
        const r = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}`, 'OROMIA_EXPERT');
        expect(r.status).toBe(200);
        const z = r.body.units.find((u: any) => u.unitId === 'ZONE-OR-ESHEWA');
        expect(z.soilSource).toBe('NSIS_CACHE');
        expect(z.differencePct).toBe(100);
        expect(r.body.notice).toMatch(/cache/);
        const alert = await ds.query(`SELECT * FROM alerts WHERE dedupe_key = $1`, [`NSIS-DOWN:${REGION}`]);
        expect(alert).toHaveLength(1);
        // a second call does not raise a second alert
        await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}`, 'OROMIA_EXPERT');
        expect(await ds.query(`SELECT 1 FROM alerts WHERE dedupe_key = $1`, [`NSIS-DOWN:${REGION}`])).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('NSIS down without a cache: units come back without soil data and the response is a fallback table', async () => {
      const spy = jest.spyOn(t.app.get(NsisAdapter), 'getProfile').mockRejectedValue(new Error('NSIS timeout'));
      await ds.query(`DELETE FROM nsis_soil_cache WHERE unit_id = ANY($1)`, [ZONES]);
      try {
        const r = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}`, 'OROMIA_EXPERT');
        expect(r.status).toBe(200);
        expect(r.body.fallback).toBe(true);
        expect(r.body.missingSoilUnits.sort()).toEqual([...ZONES].sort());
        expect(r.body.units.find((u: any) => u.unitId === 'ZONE-OR-ESHEWA')).toMatchObject({ demandQtl: 40, soilNeedQtl: null, basis: expect.stringMatching(/No soil data/) });
      } finally {
        spy.mockRestore();
        await setSoil('ZONE-OR-ESHEWA', { p: 80, acid: 45 });
      }
    });

    it('answers within 2 seconds for a region at woreda level', async () => {
      const started = Date.now();
      const r = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}&level=woreda`, 'OROMIA_EXPERT');
      expect(r.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(2000);
    });
  });

  describe('trends', () => {
    it('returns demand per season and zone from demand_totals; uptake and repayment are marked not available', async () => {
      await setTotal('MEHER-2024', 'ZONE-OR-ESHEWA', 'UREA', 100);
      await setTotal('MEHER-2025', 'ZONE-OR-ESHEWA', 'UREA', 120);
      await setTotal(SEASON, 'ZONE-OR-ESHEWA', 'UREA', 150);
      const r = await api('get', `/regions/${REGION}/trends?type=UREA`, 'OROMIA_EXPERT');
      expect(r.status).toBe(200);
      expect(r.body.fertilizerType).toBe('UREA');
      expect(r.body.seasons.map((s: any) => s.id)).toEqual(['MEHER-2024', 'MEHER-2025', SEASON]);
      const z = r.body.zones.find((x: any) => x.zoneId === 'ZONE-OR-ESHEWA');
      expect(z.series.map((s: any) => s.demandMT)).toEqual([10, 12, 15]);
      expect(r.body.uptake.available).toBe(false);
      expect(r.body.repayment.available).toBe(false);
    });

    it('defaults to all fertilizer types', async () => {
      const r = await api('get', `/regions/${REGION}/trends`, 'OROMIA_EXPERT');
      expect(r.body.fertilizerType).toBe(ALL_TYPES);
    });
  });

  describe('expert alerts', () => {
    it('anomaly: a zone moving more than 30% against the previous Meher raises one alert, then dedupes, then resolves', async () => {
      await setTotal('MEHER-2025', 'ZONE-OR-ESHEWA', ALL_TYPES, 30);
      await setTotal(SEASON, 'ZONE-OR-ESHEWA', ALL_TYPES, 40); // +33%
      const first = await evaluate();
      expect(first.status).toBe(200);
      const anomaly = (await regionalAlerts()).filter((a: any) => a.dedupe_key.includes(':ANOMALY:ZONE-OR-ESHEWA:ALL'));
      expect(anomaly).toHaveLength(1);
      expect(anomaly[0]).toMatchObject({ unit_id: 'ZONE-OR-ESHEWA', severity: 'MEDIUM_YELLOW', resolved: false });

      await evaluate();
      expect((await regionalAlerts()).filter((a: any) => a.dedupe_key.includes(':ANOMALY:ZONE-OR-ESHEWA:ALL'))).toHaveLength(1);

      await setTotal(SEASON, 'ZONE-OR-ESHEWA', ALL_TYPES, 32); // +7%
      const cleared = await evaluate();
      expect(cleared.body.resolved).toBeGreaterThan(0);
      expect((await regionalAlerts()).find((a: any) => a.dedupe_key.includes(':ANOMALY:ZONE-OR-ESHEWA:ALL'))).toMatchObject({ resolved: true, status: 'RESOLVED' });
    });

    it('discrepancy: needs 3 earlier seasons and fires beyond 2 standard deviations', async () => {
      await setTotal('MEHER-2023', 'ZONE-OR-ARSI', ALL_TYPES, 100);
      await setTotal('MEHER-2024', 'ZONE-OR-ARSI', ALL_TYPES, 105);
      await evaluate();
      expect((await regionalAlerts()).some((a: any) => a.dedupe_key.includes(':DISCREPANCY:ZONE-OR-ARSI'))).toBe(false); // only 2 seasons

      await setTotal('MEHER-2025', 'ZONE-OR-ARSI', ALL_TYPES, 95);
      await setTotal(SEASON, 'ZONE-OR-ARSI', ALL_TYPES, 100);
      await evaluate();
      expect((await regionalAlerts()).some((a: any) => a.dedupe_key.includes(':DISCREPANCY:ZONE-OR-ARSI'))).toBe(false); // within history

      await setTotal(SEASON, 'ZONE-OR-ARSI', ALL_TYPES, 200);
      await evaluate();
      expect((await regionalAlerts()).find((a: any) => a.dedupe_key.includes(':DISCREPANCY:ZONE-OR-ARSI'))).toMatchObject({ severity: 'HIGH_ORANGE', resolved: false });
    });

    it('pending approval: a zone package waiting 3 / 5 / 7 days is Medium / High / Critical', async () => {
      const id = packageId(SEASON, 'ZONE-OR-WESTSHEWA', 1);
      await ds.query(
        `INSERT INTO demand_packages (id, unit_type, admin_unit_id, season_id, revision, status, submitted_at) VALUES ($1, 'ZONE', 'ZONE-OR-WESTSHEWA', $2, 1, 'SUBMITTED', now() - interval '4 days')`,
        [id, SEASON]
      );
      const pending = async () => (await regionalAlerts()).filter((a: any) => a.dedupe_key.includes(':PENDING:ZONE-OR-WESTSHEWA') && !a.resolved);
      await evaluate();
      expect((await pending()).map((a: any) => a.severity)).toEqual(['MEDIUM_YELLOW']);

      await ds.query(`UPDATE demand_packages SET submitted_at = now() - interval '8 days' WHERE id = $1`, [id]);
      await evaluate();
      expect((await pending()).map((a: any) => a.severity)).toEqual(['CRITICAL_RED']); // the lower tier resolved

      await ds.query(`UPDATE demand_packages SET status = 'APPROVED' WHERE id = $1`, [id]);
      await evaluate();
      expect(await pending()).toHaveLength(0);
    });

    it('soil mismatch: raises for the flagged zone and honours thresholds from settings', async () => {
      await evaluate();
      const soil = () => regionalAlerts().then((rows: any[]) => rows.filter(a => a.dedupe_key.includes(':SOIL:ZONE-OR-ESHEWA') && !a.resolved));
      await setTotal(SEASON, 'ZONE-OR-ESHEWA', ALL_TYPES, 40);
      await evaluate();
      expect(await soil()).toHaveLength(1);
      expect((await soil())[0].severity).toBe('HIGH_ORANGE'); // hotspot

      await ds.query(`INSERT INTO settings (key, value, updated_by) VALUES ('regionalAlerts', $1, 'test') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ [REGION]: { soilMismatchPct: 150 } })]);
      await evaluate();
      expect(await soil()).toHaveLength(0);
    });

    it('notifies the regional users and MoA of a new alert', async () => {
      const n = await ds.query(`SELECT recipient_role, recipient_unit_id FROM notifications WHERE title LIKE '%Regional%' OR title LIKE '[%' ORDER BY id DESC LIMIT 50`);
      expect(n.some((x: any) => x.recipient_role === 'REGION' && x.recipient_unit_id === REGION)).toBe(true);
      expect(n.some((x: any) => x.recipient_role === 'MOA')).toBe(true);
    });
  });

  describe('analysis report', () => {
    const exportAs = (format: string, who = 'OROMIA_EXPERT') => api('get', `/regions/${REGION}/analysis/export?format=${format}&seasonId=${SEASON}`, who).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

    it('CSV, Excel and PDF carry the overlay, hotspots, trend and alerts; every export is audited', async () => {
      await setSoil('ZONE-OR-ESHEWA', { p: 80, acid: 45 });
      const csv = await exportAs('csv');
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      const text = (csv.body as Buffer).toString('utf8');
      expect(text).toContain('Demand vs soil need (zone)');
      expect(text).toContain('Hotspots');
      expect(text).toContain('Trend - approved demand per season (MT)');
      expect(text).toContain('Open expert alerts');
      expect(text).toContain('East Shewa');

      const xlsx = await exportAs('xlsx');
      expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
      expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');

      const pdf = await exportAs('pdf');
      expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
      expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');

      const [n] = await ds.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'DATA_EXPORT' AND target = $1`, [`REGIONAL_ANALYSIS/${REGION}`]);
      expect(n.n).toBe(3);
    });

    it('wrong region 403; an unknown format is rejected', async () => {
      expect((await exportAs('csv', 'AMHARA_EXPERT')).status).toBe(403);
      expect((await api('get', `/regions/${REGION}/analysis/export?format=doc`, 'OROMIA_EXPERT')).status).toBe(422);
    });
  });

  describe('deactivated zones', () => {
    it('take no part in the overlay, the trends or the pre-submission completeness check', async () => {
      await ds.query(`UPDATE admin_units SET active = false WHERE id = 'ZONE-OR-WESTSHEWA'`);
      try {
        const overlay = await api('get', `/regions/${REGION}/soil-overlay?seasonId=${SEASON}`, 'OROMIA_EXPERT');
        expect(overlay.body.units.map((u: any) => u.unitId)).not.toContain('ZONE-OR-WESTSHEWA');
        const trends = await api('get', `/regions/${REGION}/trends`, 'OROMIA_EXPERT');
        expect(trends.body.zones.map((z: any) => z.zoneId)).not.toContain('ZONE-OR-WESTSHEWA');
        const check = await api('get', `/regions/${REGION}/pre-submission-check?seasonId=${SEASON}`, 'OROMIA_EXPERT');
        expect(JSON.stringify(check.body.issues)).not.toMatch(/West Shewa/i);
      } finally {
        await ds.query(`UPDATE admin_units SET active = true WHERE id = 'ZONE-OR-WESTSHEWA'`);
      }
    });
  });

  describe('permissions and scope', () => {
    it.each(['soil-overlay', 'trends'])('%s: another region 403, a DA 403', async path => {
      expect((await api('get', `/regions/${REGION}/${path}`, 'AMHARA_EXPERT')).status).toBe(403);
      expect((await api('get', `/regions/${REGION}/${path}`, 'DA')).status).toBe(403);
    });
    it('alerts/evaluate: another region 403', async () => {
      expect((await evaluate('AMHARA_EXPERT')).status).toBe(403);
    });
  });
});
