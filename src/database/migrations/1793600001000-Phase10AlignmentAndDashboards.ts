import { MigrationInterface, QueryRunner } from 'typeorm';

export class Phase10AlignmentAndDashboards1793600001000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "warehouses"
        ADD COLUMN IF NOT EXISTS "admin_unit_id" varchar(40);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_warehouses_admin_unit_id"
        ON "warehouses" ("admin_unit_id");
    `);
    await queryRunner.query(`
      UPDATE "warehouses" w
      SET "admin_unit_id" = w."region_id"
      WHERE w."admin_unit_id" IS NULL
        AND w."region_id" IS NOT NULL
        AND EXISTS (SELECT 1 FROM "admin_units" au WHERE au."id" = w."region_id");
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "integration_sync_state" (
        "feed_key" varchar(40) PRIMARY KEY,
        "label" varchar(120) NOT NULL,
        "last_synced_at" timestamptz,
        "sla_minutes" int NOT NULL DEFAULT 1440,
        "status" varchar(20) NOT NULL DEFAULT 'HEALTHY',
        "last_error" text,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(`
      INSERT INTO "integration_sync_state" ("feed_key", "label", "last_synced_at", "sla_minutes", "status")
      VALUES
        ('EABC_PROCUREMENT', 'EABC Procurement & Tenders', now(), 1440, 'HEALTHY'),
        ('ECAE_QUALITY', 'ECAE Quality & Lab Inspections', now(), 1440, 'HEALTHY'),
        ('ESLSE_VESSELS', 'ESLSE Maritime & Port Vessels', now(), 720, 'HEALTHY'),
        ('SALES_ECX', 'ECX Commodity & Sales Prices', now(), 1440, 'HEALTHY'),
        ('LOGISTICS_FLEET', 'Fleet GPS & Dispatch Tracking', now(), 60, 'HEALTHY'),
        ('WAREHOUSES', 'Regional Depot & Inventory Balances', now(), 720, 'HEALTHY')
      ON CONFLICT ("feed_key") DO NOTHING;
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dashboard_layouts" (
        "user_id" varchar(40) NOT NULL,
        "role" varchar(40) NOT NULL,
        "widgets" jsonb NOT NULL DEFAULT '[]',
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("user_id", "role")
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "dashboard_layouts";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "integration_sync_state";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_warehouses_admin_unit_id";`);
    await queryRunner.query(`ALTER TABLE "warehouses" DROP COLUMN IF EXISTS "admin_unit_id";`);
  }
}
