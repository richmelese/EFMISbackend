import { MigrationInterface, QueryRunner } from 'typeorm';

/** Scope quota_adjustment_requests per season so switching seasons starts clean. */
export class QuotaAdjustmentSeason1793800002000 implements MigrationInterface {
  name = 'QuotaAdjustmentSeason1793800002000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "quota_adjustment_requests" ADD COLUMN IF NOT EXISTS "season" varchar(40)`);
    await q.query(
      `UPDATE "quota_adjustment_requests" SET "season" = COALESCE((SELECT "name" FROM "seasons" WHERE "is_current" = true LIMIT 1), 'Meher 2026') WHERE "season" IS NULL`
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS "IDX_quota_adj_season_region" ON "quota_adjustment_requests" ("season", "region_id")`
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_quota_adj_season_region"`);
    await q.query(`ALTER TABLE "quota_adjustment_requests" DROP COLUMN IF EXISTS "season"`);
  }
}
