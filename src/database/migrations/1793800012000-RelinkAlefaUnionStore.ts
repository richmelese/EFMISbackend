import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WH-ALEFA-UNION was seeded with admin_unit_id 'UNI-AM-ALEFA', but the Alefa Union admin unit is provisioned
 * as 'UNI-WD-ALEFA' (derived from WOR-WD-ALEFA). The dangling link hid the store from the Union dashboard and
 * left the Issue-to-PC dropdown empty. Re-point the store to whichever UNION unit sits under the Alefa Woreda.
 */
export class RelinkAlefaUnionStore1793800012000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `UPDATE warehouses w
          SET admin_unit_id = u.id
         FROM (SELECT id FROM admin_units WHERE type = 'UNION' AND parent_id = 'WOR-WD-ALEFA' ORDER BY sort, id LIMIT 1) u
        WHERE w.code = 'WH-ALEFA-UNION'
          AND w.kind = 'UNION_STORE'
          AND NOT EXISTS (SELECT 1 FROM admin_units a WHERE a.id = w.admin_unit_id AND a.type = 'UNION')`
    );
  }

  public async down(): Promise<void> {
    // Data repair only; restoring the dangling reference would reintroduce the bug.
  }
}
