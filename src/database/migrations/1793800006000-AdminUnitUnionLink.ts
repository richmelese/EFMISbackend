import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add nullable union_id on admin_units so Primary Cooperatives (PC) under Kebeles
 * can link to their serving Cooperative Union without altering Kebele -> PC parent_id.
 */
export class AdminUnitUnionLink1793800006000 implements MigrationInterface {
  name = 'AdminUnitUnionLink1793800006000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "admin_units" ADD COLUMN IF NOT EXISTS "union_id" varchar(40) NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_admin_units_union_id" ON "admin_units" ("union_id")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_admin_units_union_id"`);
    await q.query(`ALTER TABLE "admin_units" DROP COLUMN IF EXISTS "union_id"`);
  }
}
