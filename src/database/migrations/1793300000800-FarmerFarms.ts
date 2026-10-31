import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 2 Stage A (REQ-1.1-001): a farmer is one identity with one or more farms, placed on the unit tree.
 *
 * - `farms` holds what belongs to a piece of land: land certificate, size (exact `numeric`), tenure, irrigation, GPS
 *   and previous-season crops. Each existing farmer gets one farm (PLOT-YYYY-XXXXX, same number as the farmer id).
 *   Irrigation text such as "Yes (Awash River Basin Canal)" becomes irrigation = true, type River, detail kept;
 *   "No (Rainfed Meher)" becomes irrigation = false without detail.
 * - `farmers.admin_unit_id` is the farmer's kebele on the unit tree (same id as the legacy kebele), used for scope.
 * - `farmers.zone_id` / `zone` become nullable: a kebele under a special woreda or a city administration has no zone.
 * - The per-region farm-size maximum moves from `regions.max_farm_size_ha` to the `maxFarmSizeHa` setting.
 *
 * The farm columns are dropped from `farmers` only after the backfill is checked (one active farm per active farmer,
 * same total area); the migration fails otherwise. Season, approval and demand fields stay until Phase 3.
 */
export class FarmerFarms1793300000800 implements MigrationInterface {
  name = 'FarmerFarms1793300000800';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "farms" (
        "id" character varying(20) NOT NULL,
        "farmer_id" character varying(20) NOT NULL,
        "land_cert_number" character varying(60) NOT NULL,
        "land_cert_verified" boolean NOT NULL DEFAULT false,
        "size_ha" numeric(10,2) NOT NULL,
        "tenure" character varying(20),
        "irrigation" boolean NOT NULL DEFAULT false,
        "irrigation_type" character varying(20),
        "irrigation_detail" character varying(120),
        "gps_lat" numeric(9,6),
        "gps_lng" numeric(9,6),
        "crops" jsonb NOT NULL DEFAULT '[]',
        "active" boolean NOT NULL DEFAULT true,
        "version" integer NOT NULL DEFAULT 1,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_farms" PRIMARY KEY ("id"),
        CONSTRAINT "FK_farms_farmer" FOREIGN KEY ("farmer_id") REFERENCES "farmers"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_farms_size" CHECK ("size_ha" > 0),
        CONSTRAINT "CHK_farms_irrigation_type" CHECK ("irrigation_type" IS NULL OR "irrigation_type" IN ('River', 'Dam', 'Well', 'Other'))
      )`);
    await q.query(`CREATE INDEX "IDX_farms_farmer_id" ON "farms" ("farmer_id")`);
    await q.query(`CREATE UNIQUE INDEX "uq_farms_land_cert_active" ON "farms" ("land_cert_number") WHERE active`);

    await q.query(`
      INSERT INTO farms (id, farmer_id, land_cert_number, land_cert_verified, size_ha, tenure, irrigation, irrigation_type, irrigation_detail,
                         gps_lat, gps_lng, crops, active, created_at, updated_at)
      SELECT regexp_replace(f.id, '^FARM-', 'PLOT-'), f.id, f.land_cert_number, f.land_cert_verified, round(f.farm_size_ha::numeric, 2),
             f.land_tenure,
             i.yes,
             CASE WHEN NOT i.yes THEN NULL
                  WHEN i.txt ~* '(river|canal|stream)' THEN 'River'
                  WHEN i.txt ~* 'dam' THEN 'Dam'
                  WHEN i.txt ~* '(well|borehole)' THEN 'Well'
                  ELSE 'Other' END,
             CASE WHEN i.yes THEN NULLIF(substring(i.txt from '\\(([^)]*)\\)'), '') END,
             round(f.gps_lat::numeric, 6), round(f.gps_lng::numeric, 6), f.crops, NOT f.deleted, f.created_at, f.updated_at
        FROM farmers f
        CROSS JOIN LATERAL (SELECT coalesce(f.irrigation_access, '') AS txt, coalesce(f.irrigation_access, '') ~* '^\\s*yes' AS yes) i`);

    const [check] = await q.query(`
      SELECT (SELECT count(*) FROM farmers)::int AS farmers,
             (SELECT count(*) FROM farms)::int AS farms,
             (SELECT coalesce(sum(round(farm_size_ha::numeric, 2)), 0) FROM farmers WHERE NOT deleted)::text AS farmer_area,
             (SELECT coalesce(sum(size_ha), 0) FROM farms WHERE active)::text AS farm_area`);
    if (check.farmers !== check.farms || check.farmer_area !== check.farm_area) {
      throw new Error(`Farm backfill mismatch: ${JSON.stringify(check)}`);
    }

    // farmers.admin_unit_id: the kebele unit (shares the legacy kebele id)
    await q.query(`ALTER TABLE "farmers" ADD "admin_unit_id" character varying(40)`);
    await q.query(`UPDATE farmers SET admin_unit_id = kebele_id`);
    const [orphans] = await q.query(
      `SELECT count(*)::int AS n FROM farmers f WHERE NOT EXISTS (SELECT 1 FROM admin_units u WHERE u.id = f.admin_unit_id AND u.type = 'KEBELE')`
    );
    if (orphans.n > 0) throw new Error(`${orphans.n} farmer(s) have a kebele that is not on the unit tree`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "admin_unit_id" SET NOT NULL`);
    await q.query(`ALTER TABLE "farmers" ADD CONSTRAINT "FK_farmers_admin_unit" FOREIGN KEY ("admin_unit_id") REFERENCES "admin_units"("id") ON DELETE RESTRICT`);
    await q.query(`CREATE INDEX "IDX_farmers_admin_unit_id" ON "farmers" ("admin_unit_id")`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "zone_id" DROP NOT NULL`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "zone" DROP NOT NULL`);

    // per-region maximum farm size → setting (only regions that differ from the default are listed)
    await q.query(`
      INSERT INTO settings (key, value, updated_by)
      SELECT 'maxFarmSizeHa',
             jsonb_build_object('default', 50, 'byRegion', coalesce(jsonb_object_agg(r.id, r.max_farm_size_ha) FILTER (WHERE r.max_farm_size_ha <> 50), '{}'::jsonb)),
             'migration'
        FROM regions r
      ON CONFLICT (key) DO NOTHING`);

    await q.query(`DROP INDEX "public"."uq_farmers_land_cert_active"`);
    for (const col of ['land_cert_number', 'land_cert_verified', 'farm_size_ha', 'irrigation_access', 'land_tenure', 'crops', 'gps_lat', 'gps_lng']) {
      await q.query(`ALTER TABLE "farmers" DROP COLUMN "${col}"`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmers" ADD "land_cert_number" character varying(60)`);
    await q.query(`ALTER TABLE "farmers" ADD "land_cert_verified" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "farmers" ADD "farm_size_ha" double precision`);
    await q.query(`ALTER TABLE "farmers" ADD "irrigation_access" character varying(120)`);
    await q.query(`ALTER TABLE "farmers" ADD "land_tenure" character varying(20)`);
    await q.query(`ALTER TABLE "farmers" ADD "crops" jsonb NOT NULL DEFAULT '[]'`);
    await q.query(`ALTER TABLE "farmers" ADD "gps_lat" double precision`);
    await q.query(`ALTER TABLE "farmers" ADD "gps_lng" double precision`);
    // the first farm of each farmer (by id) carries the old columns; total area is kept
    await q.query(`
      UPDATE farmers f SET land_cert_number = p.land_cert_number, land_cert_verified = p.land_cert_verified,
             farm_size_ha = t.total, land_tenure = p.tenure, crops = p.crops, gps_lat = p.gps_lat, gps_lng = p.gps_lng,
             irrigation_access = CASE WHEN p.irrigation THEN 'Yes (' || coalesce(p.irrigation_detail, p.irrigation_type, 'Other') || ')' ELSE 'No' END
        FROM (SELECT DISTINCT ON (farmer_id) * FROM farms ORDER BY farmer_id, active DESC, id) p,
             (SELECT farmer_id, sum(size_ha) FILTER (WHERE active) AS total FROM farms GROUP BY farmer_id) t
       WHERE p.farmer_id = f.id AND t.farmer_id = f.id`);
    await q.query(`UPDATE farmers f SET farm_size_ha = (SELECT sum(size_ha) FROM farms WHERE farmer_id = f.id) WHERE farm_size_ha IS NULL`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "land_cert_number" SET NOT NULL`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "farm_size_ha" SET NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX "uq_farmers_land_cert_active" ON "farmers" ("land_cert_number") WHERE deleted = false`);

    await q.query(`DELETE FROM settings WHERE key = 'maxFarmSizeHa'`);
    await q.query(`UPDATE farmers SET zone_id = '', zone = '' WHERE zone_id IS NULL`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "zone" SET NOT NULL`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "zone_id" SET NOT NULL`);
    await q.query(`DROP INDEX "public"."IDX_farmers_admin_unit_id"`);
    await q.query(`ALTER TABLE "farmers" DROP CONSTRAINT "FK_farmers_admin_unit"`);
    await q.query(`ALTER TABLE "farmers" DROP COLUMN "admin_unit_id"`);
    await q.query(`DROP TABLE "farms"`);
  }
}
