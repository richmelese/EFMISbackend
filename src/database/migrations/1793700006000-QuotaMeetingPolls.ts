import { MigrationInterface, QueryRunner } from 'typeorm';

export class QuotaMeetingPolls1793700006000 implements MigrationInterface {
  name = 'QuotaMeetingPolls1793700006000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "quota_meetings" ADD COLUMN IF NOT EXISTS "polls" jsonb NOT NULL DEFAULT '[]'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "quota_meetings" DROP COLUMN IF EXISTS "polls"`);
  }
}
