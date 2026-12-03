import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase L1: Backfill warehouses.admin_unit_id onto admin_units and provision
 * an Amhara Union/PC Store (Debre Markos) + WAREHOUSE_OPERATOR account.
 */
export class PhaseL1WarehouseAdminUnitAndAmharaStore1793800003000 implements MigrationInterface {
  name = 'PhaseL1WarehouseAdminUnitAndAmharaStore1793800003000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'ET' WHERE "code" IN ('WH-DJIBOUTI', 'WH-MOJO') AND "admin_unit_id" IS NULL`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'REG-AMHARA' WHERE "code" IN ('WH-BAHIRDAR', 'WH-KOMBOLCHA') AND "admin_unit_id" IS NULL`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'REG-OROMIA' WHERE "code" = 'WH-NAZRET' AND "admin_unit_id" IS NULL`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'WOR-OR-ADAMA' WHERE "code" = 'WH-ADAMA-UNION' AND "admin_unit_id" IS NULL`);

    await q.query(`
      INSERT INTO "warehouses" ("code", "name", "kind", "address", "latitude", "longitude", "capacity_mt", "region_id", "admin_unit_id", "status", "sort")
      VALUES (
        'WH-DEBREM-UNION',
        'Debre Markos Union Store (Amhara PC Hub)',
        'UNION_STORE',
        'Debre Markos Zuria, East Gojjam, Amhara',
        10.334,
        37.727,
        5000,
        'REG-AMHARA',
        'WOR-AM-DEBREM',
        'ACTIVE',
        6
      )
      ON CONFLICT ("code") DO NOTHING
    `);

    await q.query(`
      INSERT INTO "users" ("id", "full_name", "email", "password_hash", "pin_hash", "role", "region_id", "zone_id", "woreda_id", "warehouse_id", "active", "must_change_password")
      SELECT
        'U-WH-AM-01',
        'Debre Markos Union Storekeeper',
        'store.debremarkos@efmis.gov.et',
        src."password_hash",
        src."pin_hash",
        'WAREHOUSE_OPERATOR',
        'REG-AMHARA',
        'ZONE-AM-EGOJJAM',
        'WOR-AM-DEBREM',
        (SELECT "id" FROM "warehouses" WHERE "code" = 'WH-DEBREM-UNION' LIMIT 1),
        true,
        false
      FROM "users" src
      WHERE src."email" = 'store.adamaunion@efmis.gov.et'
        AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."email" = 'store.debremarkos@efmis.gov.et')
      LIMIT 1
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "users" WHERE "email" = 'store.debremarkos@efmis.gov.et'`);
    await q.query(`DELETE FROM "warehouses" WHERE "code" = 'WH-DEBREM-UNION'`);
  }
}
