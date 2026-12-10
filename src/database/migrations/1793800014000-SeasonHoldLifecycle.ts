import { MigrationInterface, QueryRunner } from 'typeorm';

export class SeasonHoldLifecycle1793800014000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE seasons DROP CONSTRAINT IF EXISTS "CHK_seasons_status"`);
    await q.query(`ALTER TABLE seasons ADD CONSTRAINT "CHK_seasons_status" CHECK (status IN ('PLANNING', 'OPEN', 'ON_HOLD', 'CLOSED'))`);
    await q.query(`
      ALTER TABLE seasons
        ADD COLUMN IF NOT EXISTS hold_reason TEXT NULL,
        ADD COLUMN IF NOT EXISTS held_at TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ NULL
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE seasons
        DROP COLUMN IF EXISTS closed_at,
        DROP COLUMN IF EXISTS held_at,
        DROP COLUMN IF EXISTS hold_reason
    `);
    await q.query(`UPDATE seasons SET status = 'OPEN' WHERE status = 'ON_HOLD'`);
    await q.query(`ALTER TABLE seasons DROP CONSTRAINT IF EXISTS "CHK_seasons_status"`);
    await q.query(`ALTER TABLE seasons ADD CONSTRAINT "CHK_seasons_status" CHECK (status IN ('PLANNING', 'OPEN', 'CLOSED'))`);
  }
}
