import { MigrationInterface, QueryRunner } from 'typeorm';

/** Dynamic crops, fertilizer types (activation + order) and per-unit soil profiles. */
export class Agronomy1793700002000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "fertilizer_types" ADD COLUMN IF NOT EXISTS "active" boolean NOT NULL DEFAULT true`);
    await q.query(`ALTER TABLE "fertilizer_types" ADD COLUMN IF NOT EXISTS "sort" integer NOT NULL DEFAULT 0`);
    await q.query(`ALTER TABLE "fertilizer_types" ADD COLUMN IF NOT EXISTS "built_in" boolean NOT NULL DEFAULT false`);
    await q.query(`INSERT INTO "fertilizer_types" ("code", "name", "unit", "color", "description") VALUES
      ('NPSB', 'NPSB (18.9-37.7-0+6.95S+0.1B)', 'Quintals / MT', '#059669', 'Boron-fortified blend for deficient soils'),
      ('UREA', 'Urea Granular (46% N)', 'Quintals / MT', '#3B82F6', 'High-nitrogen top dressing fertilizer')
      ON CONFLICT ("code") DO NOTHING`);
    await q.query(`UPDATE "fertilizer_types" SET "built_in" = true, "active" = true, "sort" = CASE "code" WHEN 'NPSB' THEN 1 ELSE 2 END WHERE "code" IN ('NPSB', 'UREA')`);
    await q.query(`UPDATE "fertilizer_types" SET "active" = false, "sort" = 100 WHERE "code" NOT IN ('NPSB', 'UREA')`);

    await q.query(`CREATE TABLE IF NOT EXISTS "crops" (
      "id" varchar(40) PRIMARY KEY,
      "name" varchar(120) NOT NULL UNIQUE,
      "name_am" varchar(160),
      "name_om" varchar(160),
      "is_legume" boolean NOT NULL DEFAULT false,
      "active" boolean NOT NULL DEFAULT true,
      "sort" integer NOT NULL DEFAULT 0,
      "rates" jsonb NOT NULL DEFAULT '{}',
      "max_rates" jsonb NOT NULL DEFAULT '{}',
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query(`INSERT INTO "crops" ("id", "name", "is_legume", "sort", "rates", "max_rates") VALUES
      ('TEFF', 'Teff', false, 1, '{"NPSB":1.0,"UREA":0.8}', '{"UREA":0.9}'),
      ('WHEAT', 'Wheat', false, 2, '{"NPSB":1.0,"UREA":1.0}', '{"UREA":1.4}'),
      ('MAIZE', 'Maize', false, 3, '{"NPSB":1.2,"UREA":1.5}', '{"UREA":2.0}'),
      ('BARLEY', 'Barley', false, 4, '{"NPSB":1.0,"UREA":0.8}', '{"UREA":1.2}'),
      ('SORGHUM', 'Sorghum', false, 5, '{"NPSB":0.8,"UREA":0.8}', '{"UREA":1.2}'),
      ('PULSES_CHICKPEAS', 'Pulses / Chickpeas', true, 6, '{"NPSB":1.0,"UREA":0.2}', '{"UREA":0.3}'),
      ('FABA_BEAN', 'Faba bean', true, 7, '{"NPSB":1.0,"UREA":0.2}', '{"UREA":0.4}'),
      ('LENTIL', 'Lentil', true, 8, '{"NPSB":1.0,"UREA":0.2}', '{"UREA":0.3}'),
      ('SUGARCANE', 'Sugarcane', false, 9, '{}', '{}'),
      ('OILSEEDS', 'Oilseeds', false, 10, '{}', '{}'),
      ('VEGETABLES', 'Vegetables', false, 11, '{}', '{}')
      ON CONFLICT ("id") DO NOTHING`);

    await q.query(`CREATE TABLE IF NOT EXISTS "admin_unit_soil_profiles" (
      "unit_id" varchar(40) PRIMARY KEY REFERENCES "admin_units"("id") ON DELETE CASCADE,
      "profile" jsonb NOT NULL,
      "updated_by" varchar(40),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "admin_unit_soil_profiles"`);
    await q.query(`DROP TABLE IF EXISTS "crops"`);
    await q.query(`ALTER TABLE "fertilizer_types" DROP COLUMN IF EXISTS "built_in"`);
    await q.query(`ALTER TABLE "fertilizer_types" DROP COLUMN IF EXISTS "sort"`);
    await q.query(`ALTER TABLE "fertilizer_types" DROP COLUMN IF EXISTS "active"`);
  }
}
