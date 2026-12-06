import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Seed one Cooperative Union admin unit per Woreda, link the 2 Kebele PCs under each Woreda
 * to that Union (admin_units.union_id), and point each UNION_STORE warehouse's admin_unit_id
 * to its Union admin unit.
 */
export class SeedUnionAdminUnitsAndLinks1793800007000 implements MigrationInterface {
  name = 'SeedUnionAdminUnitsAndLinks1793800007000';

  public async up(q: QueryRunner): Promise<void> {
    const unions = [
      {
        id: 'UNI-AM-DEBREM',
        code: 'UNI-AM-DEBREM',
        name: 'Debre Markos Cooperative Union',
        woredaId: 'WOR-AM-DEBREM',
        path: 'ET.REG_AMHARA.ZONE_AM_EGOJJAM.WOR_AM_DEBREM.UNI_AM_DEBREM',
        warehouseCode: 'WH-DEBREM-UNION',
        pcIds: ['PC-KEB-EG-01', 'PC-KEB-EG-02']
      },
      {
        id: 'UNI-AM-ALEFA',
        code: 'UNI-AM-ALEFA',
        name: 'Alefa Cooperative Union',
        woredaId: 'WOR-WD-ALEFA',
        path: 'ET.REG_AMHARA.ZONE_ZN_CG.WOR_WD_ALEFA.UNI_AM_ALEFA',
        warehouseCode: 'WH-ALEFA-UNION',
        pcIds: ['PC-KEB-KB-01', 'PC-KEB-AM-ZN-WD-ALEFA-KB-02']
      },
      {
        id: 'UNI-OR-ADAMA',
        code: 'UNI-OR-ADAMA',
        name: 'Adama Cooperative Union',
        woredaId: 'WOR-OR-ADAMA',
        path: 'ET.REG_OROMIA.ZONE_OR_ESHEWA.WOR_OR_ADAMA.UNI_OR_ADAMA',
        warehouseCode: 'WH-ADAMA-UNION',
        pcIds: ['PC-KEB-OR-ES-01', 'PC-KEB-OR-ES-02']
      },
      {
        id: 'UNI-OR-ASELLA',
        code: 'UNI-OR-ASELLA',
        name: 'Asella Cooperative Union',
        woredaId: 'WOR-OR-ASELLA',
        path: 'ET.REG_OROMIA.ZONE_OR_ARSI.WOR_OR_ASELLA.UNI_OR_ASELLA',
        warehouseCode: 'WH-ASELLA-UNION',
        pcIds: ['PC-KEB-OR-AR-01', 'PC-KEB-OR-AR-02']
      }
    ];

    for (const u of unions) {
      await q.query(
        `
        INSERT INTO "admin_units" ("id", "type", "code", "name", "parent_id", "path", "active", "sort")
        SELECT $1::varchar, 'UNION', $2::varchar, $3::varchar, w."id", CAST($5 AS ltree), true, 1
        FROM "admin_units" w
        WHERE w."id" = $4
        ON CONFLICT ("id") DO NOTHING
      `,
        [u.id, u.code, u.name, u.woredaId, u.path]
      );

      await q.query(
        `UPDATE "admin_units" SET "union_id" = $1 WHERE "id" = ANY($2) AND "type" = 'PC'`,
        [u.id, u.pcIds]
      );

      await q.query(
        `UPDATE "warehouses" SET "admin_unit_id" = $1::varchar WHERE "code" = $2 AND EXISTS (SELECT 1 FROM "admin_units" au WHERE au."id" = $1::varchar)`,
        [u.id, u.warehouseCode]
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'WOR-AM-DEBREM' WHERE "code" = 'WH-DEBREM-UNION'`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'WOR-WD-ALEFA' WHERE "code" = 'WH-ALEFA-UNION'`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'WOR-OR-ADAMA' WHERE "code" = 'WH-ADAMA-UNION'`);
    await q.query(`UPDATE "warehouses" SET "admin_unit_id" = 'WOR-OR-ASELLA' WHERE "code" = 'WH-ASELLA-UNION'`);
    await q.query(`UPDATE "admin_units" SET "union_id" = NULL WHERE "union_id" IN ('UNI-AM-DEBREM', 'UNI-AM-ALEFA', 'UNI-OR-ADAMA', 'UNI-OR-ASELLA')`);
    await q.query(`DELETE FROM "admin_units" WHERE "id" IN ('UNI-AM-DEBREM', 'UNI-AM-ALEFA', 'UNI-OR-ADAMA', 'UNI-OR-ASELLA')`);
  }
}
