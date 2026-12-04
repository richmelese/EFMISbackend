import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase L3 Cleanup & Alignment:
 * - Backfill warehouses.admin_unit_id where still null (Djibouti, Mojo, Kombolcha, Nazret, Adama Union).
 * - Provision 1 Union Store per Woreda (add WH-ALEFA-UNION for Amhara & WH-ASELLA-UNION for Oromia) + storekeepers.
 * - Remove extra regional depot WH-BAHIRDAR (and routes RT-MOJO-BDR, RT-BDR-DEBREM, RT-MOJO-ADU) so each region has 1 Regional Depot + 2 Union Stores.
 * - Seed routes RT-KOMB-DEBREM, RT-KOMB-ALEFA, RT-NAZ-ASELLA.
 */
export class PhaseL3UnionPerWoredaCleanup1793800005000 implements MigrationInterface {
  name = 'PhaseL3UnionPerWoredaCleanup1793800005000';

  public async up(q: QueryRunner): Promise<void> {
    // 1. Backfill admin_unit_id on existing warehouses
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'ET' WHERE "code" IN ('WH-DJIBOUTI', 'WH-MOJO') AND "admin_unit_id" IS NULL`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'REG-AMHARA' WHERE "code" = 'WH-KOMBOLCHA' AND "admin_unit_id" IS NULL`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'REG-OROMIA' WHERE "code" = 'WH-NAZRET' AND "admin_unit_id" IS NULL`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'WOR-OR-ADAMA' WHERE "code" = 'WH-ADAMA-UNION' AND "admin_unit_id" IS NULL`);

    // 2. Provision 1 Union Store per remaining Woreda (Alefa in Amhara, Asella in Oromia)
    await q.query(`
      INSERT INTO "warehouses" ("code", "name", "kind", "address", "latitude", "longitude", "capacity_mt", "region_id", "admin_unit_id", "status", "sort")
      VALUES
        ('WH-ALEFA-UNION', 'Alefa Union Store (Amhara PC Hub)', 'UNION_STORE', 'Alefa, Central Gondar, Amhara', 11.883, 36.933, 4000, 'REG-AMHARA', 'WOR-WD-ALEFA', 'ACTIVE', 7),
        ('WH-ASELLA-UNION', 'Asella Union Store (Oromia PC Hub)', 'UNION_STORE', 'Asella, Arsi Zone, Oromia', 7.950, 39.133, 5000, 'REG-OROMIA', 'WOR-OR-ASELLA', 'ACTIVE', 8)
      ON CONFLICT ("code") DO NOTHING
    `);

    // 3. Provision WAREHOUSE_OPERATOR accounts for Alefa & Asella Union Stores
    await q.query(`
      INSERT INTO "users" ("id", "full_name", "email", "password_hash", "pin_hash", "role", "region_id", "zone_id", "woreda_id", "warehouse_id", "active", "must_change_password")
      SELECT
        'U-WH-AM-02',
        'Alefa Union Storekeeper',
        'store.alefa@efmis.gov.et',
        src."password_hash",
        src."pin_hash",
        'WAREHOUSE_OPERATOR',
        'REG-AMHARA',
        'ZONE-ZN-CG',
        'WOR-WD-ALEFA',
        (SELECT "id" FROM "warehouses" WHERE "code" = 'WH-ALEFA-UNION' LIMIT 1),
        true,
        false
      FROM "users" src
      WHERE src."email" = 'store.adamaunion@efmis.gov.et'
        AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."email" = 'store.alefa@efmis.gov.et')
      LIMIT 1
    `);

    await q.query(`
      INSERT INTO "users" ("id", "full_name", "email", "password_hash", "pin_hash", "role", "region_id", "zone_id", "woreda_id", "warehouse_id", "active", "must_change_password")
      SELECT
        'U-WH-OR-02',
        'Asella Union Storekeeper',
        'store.asella@efmis.gov.et',
        src."password_hash",
        src."pin_hash",
        'WAREHOUSE_OPERATOR',
        'REG-OROMIA',
        'ZONE-OR-ARSI',
        'WOR-OR-ASELLA',
        (SELECT "id" FROM "warehouses" WHERE "code" = 'WH-ASELLA-UNION' LIMIT 1),
        true,
        false
      FROM "users" src
      WHERE src."email" = 'store.adamaunion@efmis.gov.et'
        AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."email" = 'store.asella@efmis.gov.et')
      LIMIT 1
    `);

    // 4. Remove extra Bahir Dar depot & legacy routes (only when unreferenced by shipments)
    await q.query(`
      DELETE FROM "route_milestones"
      WHERE "route_id" IN (SELECT "id" FROM "routes" WHERE "code" IN ('RT-MOJO-BDR', 'RT-BDR-DEBREM', 'RT-MOJO-ADU'))
        AND NOT EXISTS (
          SELECT 1 FROM "shipments" s
          JOIN "routes" r ON r."id" = s."route_id"
          WHERE r."code" IN ('RT-MOJO-BDR', 'RT-BDR-DEBREM', 'RT-MOJO-ADU')
        )
    `);

    await q.query(`
      DELETE FROM "routes" r
      WHERE r."code" IN ('RT-MOJO-BDR', 'RT-BDR-DEBREM', 'RT-MOJO-ADU')
        AND NOT EXISTS (SELECT 1 FROM "shipments" s WHERE s."route_id" = r."id")
    `);

    await q.query(`
      DELETE FROM "geofence_states"
      WHERE "geofence_id" IN (
        SELECT g."id" FROM "geofences" g
        JOIN "warehouses" w ON w."id" = g."warehouse_id"
        WHERE w."code" = 'WH-BAHIRDAR'
      )
    `);

    await q.query(`
      DELETE FROM "geofences"
      WHERE "warehouse_id" IN (SELECT "id" FROM "warehouses" WHERE "code" = 'WH-BAHIRDAR')
    `);

    await q.query(`
      DELETE FROM "warehouses" w
      WHERE w."code" = 'WH-BAHIRDAR'
        AND NOT EXISTS (SELECT 1 FROM "shipments" s WHERE s."origin_warehouse_id" = w."id" OR s."destination_warehouse_id" = w."id")
        AND NOT EXISTS (SELECT 1 FROM "inventory_lots" l WHERE l."warehouse_id" = w."id")
        AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."warehouse_id" = w."id")
    `);

    // 5. Seed the clean Regional -> Union corridors (7 routes total)
    const corridors = [
      {
        code: 'RT-KOMB-DEBREM',
        name: 'Kombolcha Regional → Debre Markos Union Store',
        originCode: 'WH-KOMBOLCHA',
        destCode: 'WH-DEBREM-UNION',
        distanceKm: 480,
        durationMin: 540
      },
      {
        code: 'RT-KOMB-ALEFA',
        name: 'Kombolcha Regional → Alefa Union Store',
        originCode: 'WH-KOMBOLCHA',
        destCode: 'WH-ALEFA-UNION',
        distanceKm: 430,
        durationMin: 480
      },
      {
        code: 'RT-NAZ-ASELLA',
        name: 'Nazret Buffer → Asella Union Store',
        originCode: 'WH-NAZRET',
        destCode: 'WH-ASELLA-UNION',
        distanceKm: 75,
        durationMin: 90
      }
    ];

    for (const c of corridors) {
      await q.query(
        `
        INSERT INTO "routes" ("code", "name", "origin_warehouse_id", "destination_warehouse_id", "distance_km", "estimated_duration_min", "active", "created_by")
        SELECT $1, $2, o."id", d."id", $3, $4, true, 'dispatch@eslse.gov.et'
        FROM "warehouses" o, "warehouses" d
        WHERE o."code" = $5 AND d."code" = $6
        ON CONFLICT ("code") DO NOTHING
      `,
        [c.code, c.name, c.distanceKm, c.durationMin, c.originCode, c.destCode]
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "routes" WHERE "code" IN ('RT-KOMB-DEBREM', 'RT-KOMB-ALEFA', 'RT-NAZ-ASELLA')`);
    await q.query(`DELETE FROM "users" WHERE "email" IN ('store.alefa@efmis.gov.et', 'store.asella@efmis.gov.et')`);
    await q.query(`DELETE FROM "warehouses" WHERE "code" IN ('WH-ALEFA-UNION', 'WH-ASELLA-UNION')`);
  }
}
