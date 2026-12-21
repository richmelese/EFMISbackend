import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Soil data has one home: the admin soil profiles. The region rows of the old seed table become each region's own
 * profile (a region that already has one keeps it), and stored soil answers are dropped so they are worked out again.
 */
export class SoilProfilesFromSeed1793800016000 implements MigrationInterface {
  name = 'SoilProfilesFromSeed1793800016000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      INSERT INTO "admin_unit_soil_profiles" ("unit_id", "profile", "updated_by")
      SELECT s.region_id,
        jsonb_build_object(
          'deficiencies', jsonb_build_object('N', s.n_deficiency_pct, 'P', s.p_deficiency_pct, 'S', s.s_deficiency_pct,
                                             'B', s.b_deficiency_pct, 'Zn', s.zn_deficiency_pct, 'K', s.k_deficiency_pct),
          'acidity', jsonb_build_object('averagePh', s.avg_ph, 'acidicAreaPct', s.acidic_area_pct),
          'organicMatterPct', s.organic_matter_pct,
          'recommendedRatesKgHa', jsonb_build_object('NPSB', s.recommended_npsb_kg_ha, 'UREA', s.recommended_urea_kg_ha),
          'soilType', 'Nitisol / Vertisol',
          'confidence', CASE WHEN upper(s.confidence) IN ('HIGH', 'MEDIUM', 'LOW') THEN upper(s.confidence) ELSE 'MEDIUM' END
        ),
        'system'
      FROM "nsis_soil_profiles" s
      JOIN "admin_units" a ON a.id = s.region_id
      ON CONFLICT ("unit_id") DO NOTHING
    `);
    await q.query(`DELETE FROM "nsis_soil_cache"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "admin_unit_soil_profiles" WHERE "updated_by" = 'system' AND "unit_id" IN (SELECT "region_id" FROM "nsis_soil_profiles")`);
    await q.query(`DELETE FROM "nsis_soil_cache"`);
  }
}
