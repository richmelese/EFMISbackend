import { MigrationInterface, QueryRunner } from 'typeorm';

/** How much urea the NEXT crop can save after this one (legumes leave nitrogen behind). 0 until an admin sets it. */
export class CropNitrogenCredit1793700003000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "crops" ADD COLUMN IF NOT EXISTS "nitrogen_credit_pct" double precision NOT NULL DEFAULT 0`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "crops" DROP COLUMN IF EXISTS "nitrogen_credit_pct"`);
  }
}
