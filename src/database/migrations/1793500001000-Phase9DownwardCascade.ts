import { MigrationInterface, QueryRunner } from 'typeorm';

export class Phase9DownwardCascade1793500001000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "quota_allocations"
        ADD COLUMN IF NOT EXISTS "deadline_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "reminded_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "escalated_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "logistics_ref" varchar(60);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_quota_allocations_season_level_unit"
        ON "quota_allocations" ("season", "level", "unit_id");
    `);
    await queryRunner.query(`
      ALTER TABLE "quota_amendments"
        ADD COLUMN IF NOT EXISTS "target_version" int,
        ADD COLUMN IF NOT EXISTS "rolled_back_at" timestamptz;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "quota_amendments"
        DROP COLUMN IF EXISTS "rolled_back_at",
        DROP COLUMN IF EXISTS "target_version";
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_quota_allocations_season_level_unit";`);
    await queryRunner.query(`
      ALTER TABLE "quota_allocations"
        DROP COLUMN IF EXISTS "logistics_ref",
        DROP COLUMN IF EXISTS "escalated_at",
        DROP COLUMN IF EXISTS "reminded_at",
        DROP COLUMN IF EXISTS "deadline_at";
    `);
  }
}
