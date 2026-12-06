import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Provision WAREHOUSE_OPERATOR accounts for WH-KOMBOLCHA, WH-NAZRET, WH-DJIBOUTI, and WH-DEBREM-UNION.
 */
export class SeedRemainingWarehouseOperators1793800009000 implements MigrationInterface {
  name = 'SeedRemainingWarehouseOperators1793800009000';

  public async up(q: QueryRunner): Promise<void> {
    const operators = [
      {
        id: 'U-WH-AM-KOMB',
        fullName: 'Kombolcha Regional Hub Storekeeper',
        email: 'store.kombolcha@eslse.gov.et',
        warehouseCode: 'WH-KOMBOLCHA',
        regionId: 'REG-AMHARA',
        zoneId: null,
        woredaId: null
      },
      {
        id: 'U-WH-OR-NAZ',
        fullName: 'Nazret Buffer Depot Storekeeper',
        email: 'store.nazret@eslse.gov.et',
        warehouseCode: 'WH-NAZRET',
        regionId: 'REG-OROMIA',
        zoneId: null,
        woredaId: null
      },
      {
        id: 'U-WH-DJIB',
        fullName: 'Djibouti Port Terminal Storekeeper',
        email: 'store.djibouti@eslse.gov.et',
        warehouseCode: 'WH-DJIBOUTI',
        regionId: null,
        zoneId: null,
        woredaId: null
      },
      {
        id: 'U-WH-AM-01',
        fullName: 'Debre Markos Union Storekeeper',
        email: 'store.debremarkos@efmis.gov.et',
        warehouseCode: 'WH-DEBREM-UNION',
        regionId: 'REG-AMHARA',
        zoneId: 'ZONE-AM-EGOJJAM',
        woredaId: 'WOR-AM-DEBREM'
      }
    ];

    for (const op of operators) {
      await q.query(
        `
        INSERT INTO "users" ("id", "full_name", "email", "password_hash", "pin_hash", "role", "region_id", "zone_id", "woreda_id", "warehouse_id", "active", "must_change_password")
        SELECT $1::varchar, $2::varchar, $3::varchar, src."password_hash", src."pin_hash", 'WAREHOUSE_OPERATOR', $5::varchar, $6::varchar, $7::varchar, wh."id", true, false
        FROM "users" src
        JOIN "warehouses" wh ON wh."code" = $4::varchar
        WHERE src."email" IN ('store.adamaunion@efmis.gov.et', 'admin.moa@efmis.gov.et')
          AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."email" = $3::varchar OR u."id" = $1::varchar)
        ORDER BY CASE WHEN src."email" = 'store.adamaunion@efmis.gov.et' THEN 0 ELSE 1 END
        LIMIT 1
      `,
        [op.id, op.fullName, op.email, op.warehouseCode, op.regionId, op.zoneId, op.woredaId]
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "users" WHERE "email" IN ('store.kombolcha@eslse.gov.et', 'store.nazret@eslse.gov.et', 'store.djibouti@eslse.gov.et', 'store.debremarkos@efmis.gov.et')`
    );
  }
}
