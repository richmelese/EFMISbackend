import { MigrationInterface, QueryRunner } from 'typeorm';

export class NsisSoilAndWeatherCache1793300002500 implements MigrationInterface {
  name = 'NsisSoilAndWeatherCache1793300002500';

  public async up(q: QueryRunner): Promise<void> {
    // 1. Create nsis_soil_cache table
    await q.query(`
      CREATE TABLE IF NOT EXISTS "nsis_soil_cache" (
        "id" character varying(40) NOT NULL,
        "unit_id" character varying(40) NOT NULL,
        "unit_type" character varying(20) NOT NULL,
        "n_deficiency_pct" double precision NOT NULL,
        "p_deficiency_pct" double precision NOT NULL,
        "s_deficiency_pct" double precision NOT NULL,
        "b_deficiency_pct" double precision NOT NULL,
        "zn_deficiency_pct" double precision NOT NULL,
        "k_deficiency_pct" double precision NOT NULL,
        "acidic_area_pct" double precision NOT NULL,
        "avg_ph" double precision NOT NULL,
        "organic_matter_pct" double precision NOT NULL,
        "recommended_npsb_kg_ha" double precision NOT NULL,
        "recommended_urea_kg_ha" double precision NOT NULL,
        "confidence" character varying(10) NOT NULL,
        "verified_pct" double precision NOT NULL DEFAULT 85.0,
        "soil_cores" integer NOT NULL,
        "soil_type" character varying(80),
        "data_version" character varying(30) NOT NULL,
        "fetched_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_nsis_soil_cache" PRIMARY KEY ("id")
      )
    `);

    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_nsis_soil_cache_unit" ON "nsis_soil_cache" ("unit_id")`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_nsis_soil_cache_unit_type" ON "nsis_soil_cache" ("unit_type")`);

    // 2. Create weather_cache table
    await q.query(`
      CREATE TABLE IF NOT EXISTS "weather_cache" (
        "id" character varying(40) NOT NULL,
        "unit_id" character varying(40) NOT NULL,
        "unit_type" character varying(20) NOT NULL,
        "drought_risk" character varying(20) NOT NULL,
        "flood_risk" character varying(20) NOT NULL DEFAULT 'LOW',
        "rainfall_anomaly_pct" double precision NOT NULL,
        "seasonal_forecast" character varying(100) NOT NULL,
        "confidence" character varying(10) NOT NULL,
        "data_version" character varying(30) NOT NULL,
        "fetched_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_weather_cache" PRIMARY KEY ("id")
      )
    `);

    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_weather_cache_unit" ON "weather_cache" ("unit_id")`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_weather_cache_unit_type" ON "weather_cache" ("unit_type")`);

    // 3. Backfill initial regional rows from existing nsis_soil_profiles
    await q.query(`
      INSERT INTO "nsis_soil_cache" (
        "id", "unit_id", "unit_type",
        "n_deficiency_pct", "p_deficiency_pct", "s_deficiency_pct", "b_deficiency_pct",
        "zn_deficiency_pct", "k_deficiency_pct", "acidic_area_pct", "avg_ph",
        "organic_matter_pct", "recommended_npsb_kg_ha", "recommended_urea_kg_ha",
        "confidence", "verified_pct", "soil_cores", "data_version", "fetched_at"
      )
      SELECT
        'NSIS-CACHE-' || region_id,
        region_id,
        'REGION',
        n_deficiency_pct, p_deficiency_pct, s_deficiency_pct, b_deficiency_pct,
        zn_deficiency_pct, k_deficiency_pct, acidic_area_pct, avg_ph,
        organic_matter_pct, recommended_npsb_kg_ha, recommended_urea_kg_ha,
        confidence, verified_pct, soil_cores, data_version, updated_at
      FROM "nsis_soil_profiles"
      ON CONFLICT ("unit_id") DO NOTHING
    `);

    await q.query(`
      INSERT INTO "weather_cache" (
        "id", "unit_id", "unit_type",
        "drought_risk", "flood_risk", "rainfall_anomaly_pct",
        "seasonal_forecast", "confidence", "data_version", "fetched_at"
      )
      SELECT
        'WEATHER-CACHE-' || region_id,
        region_id,
        'REGION',
        drought_risk,
        'LOW',
        rainfall_anomaly_pct,
        CASE
          WHEN rainfall_anomaly_pct < -20 THEN 'Severe Deficit / Drought Alert'
          WHEN rainfall_anomaly_pct < -5 THEN 'Below Normal Rainfall'
          WHEN rainfall_anomaly_pct > 15 THEN 'Above Normal / Flood Risk'
          ELSE 'Normal Seasonal Rainfall'
        END,
        confidence,
        data_version,
        updated_at
      FROM "nsis_soil_profiles"
      ON CONFLICT ("unit_id") DO NOTHING
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "weather_cache"`);
    await q.query(`DROP TABLE IF EXISTS "nsis_soil_cache"`);
  }
}

