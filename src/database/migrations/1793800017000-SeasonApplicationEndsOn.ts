import { MigrationInterface, QueryRunner } from 'typeorm';

/** Last day fertilizer should be applied in a season. Null for older seasons, which keep the fixed day counts. */
export class SeasonApplicationEndsOn1793800017000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS application_ends_on DATE NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE seasons DROP COLUMN IF EXISTS application_ends_on`);
  }
}
