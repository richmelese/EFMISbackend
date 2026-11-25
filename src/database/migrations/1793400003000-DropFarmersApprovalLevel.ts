import { MigrationInterface, QueryRunner } from 'typeorm';

export class DropFarmersApprovalLevel1793400003000 implements MigrationInterface {
  name = 'DropFarmersApprovalLevel1793400003000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmers" DROP COLUMN IF EXISTS "approval_level"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmers" ADD COLUMN IF NOT EXISTS "approval_level" character varying(60) NOT NULL DEFAULT 'Pending Kebele Review'`);
  }
}
