import { MigrationInterface, QueryRunner } from 'typeorm';

export class QuotaMeetingInvitees1793700005000 implements MigrationInterface {
  name = 'QuotaMeetingInvitees1793700005000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "quota_meetings" ADD COLUMN IF NOT EXISTS "scope" character varying(12) NOT NULL DEFAULT 'ALL'`);
    await queryRunner.query(`ALTER TABLE "quota_meetings" ADD COLUMN IF NOT EXISTS "target_region_id" character varying(40)`);
    await queryRunner.query(`ALTER TABLE "quota_meetings" ADD COLUMN IF NOT EXISTS "invitees" jsonb NOT NULL DEFAULT '[]'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "quota_meetings" DROP COLUMN IF EXISTS "invitees"`);
    await queryRunner.query(`ALTER TABLE "quota_meetings" DROP COLUMN IF EXISTS "target_region_id"`);
    await queryRunner.query(`ALTER TABLE "quota_meetings" DROP COLUMN IF EXISTS "scope"`);
  }
}
