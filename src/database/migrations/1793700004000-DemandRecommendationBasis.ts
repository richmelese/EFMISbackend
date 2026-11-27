import { MigrationInterface, QueryRunner } from 'typeorm';

/** The recommended amount saved with a request keeps what it was based on, so the farmer page shows the same number later. */
export class DemandRecommendationBasis1793700004000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmer_demands" ADD COLUMN IF NOT EXISTS "basis" jsonb`);
    await q.query(`ALTER TABLE "farmer_demands" ADD COLUMN IF NOT EXISTS "recommended_at" timestamptz`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmer_demands" DROP COLUMN IF EXISTS "recommended_at"`);
    await q.query(`ALTER TABLE "farmer_demands" DROP COLUMN IF EXISTS "basis"`);
  }
}
