import { MigrationInterface, QueryRunner } from 'typeorm';

export class FarmerAllocationHandover1793800010000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE farmer_allocations
        ADD COLUMN IF NOT EXISTS handed_over_at TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS handed_over_by VARCHAR(160) NULL
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE farmer_allocations
        DROP COLUMN IF EXISTS handed_over_by,
        DROP COLUMN IF EXISTS handed_over_at
    `);
  }
}
