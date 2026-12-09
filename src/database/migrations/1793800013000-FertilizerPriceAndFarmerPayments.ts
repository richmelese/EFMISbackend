import { MigrationInterface, QueryRunner } from 'typeorm';

export class FertilizerPriceAndFarmerPayments1793800013000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE fertilizer_types
        ADD COLUMN IF NOT EXISTS price_etb_per_qtl NUMERIC(10, 2) NULL
    `);

    // Backfill default prices on already-seeded fertilizer types without resetting/reseeding
    const defaults: Array<[string, number]> = [
      ['NPS', 4700],
      ['NPSB', 4800],
      ['UREA', 4600],
      ['DAP', 4900],
      ['NPK_ZN', 5000]
    ];
    for (const [code, price] of defaults) {
      await q.query(
        `UPDATE fertilizer_types SET price_etb_per_qtl = $2 WHERE code = $1 AND price_etb_per_qtl IS NULL`,
        [code, price]
      );
    }

    await q.query(`
      ALTER TABLE farmer_allocations
        ADD COLUMN IF NOT EXISTS payment_method VARCHAR(24) NULL,
        ADD COLUMN IF NOT EXISTS payment_status VARCHAR(24) NOT NULL DEFAULT 'UNPAID',
        ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(80) NULL,
        ADD COLUMN IF NOT EXISTS amount_etb NUMERIC(12, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS arrears_settled_etb NUMERIC(12, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ NULL
    `);

    await q.query(`
      CREATE TABLE IF NOT EXISTS farmer_payments (
        id VARCHAR(60) PRIMARY KEY,
        farmer_id VARCHAR(40) NOT NULL,
        allocation_id VARCHAR(40) NULL,
        season VARCHAR(40) NOT NULL,
        kind VARCHAR(24) NOT NULL,
        payment_method VARCHAR(24) NOT NULL,
        payment_status VARCHAR(24) NOT NULL,
        payment_reference VARCHAR(80) NOT NULL,
        fertilizer_amount_etb NUMERIC(12, 2) NOT NULL DEFAULT 0,
        arrears_settled_etb NUMERIC(12, 2) NOT NULL DEFAULT 0,
        total_etb NUMERIC(12, 2) NOT NULL DEFAULT 0,
        npsb_qtl NUMERIC(10, 2) NOT NULL DEFAULT 0,
        urea_qtl NUMERIC(10, 2) NOT NULL DEFAULT 0,
        other_qtl NUMERIC(10, 2) NOT NULL DEFAULT 0,
        notes TEXT NULL,
        recorded_by VARCHAR(160) NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    await q.query(`CREATE INDEX IF NOT EXISTS idx_farmer_payments_farmer_created ON farmer_payments (farmer_id, created_at)`);
    await q.query(`CREATE SEQUENCE IF NOT EXISTS farmer_receipt_seq START 1`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP SEQUENCE IF EXISTS farmer_receipt_seq`);
    await q.query(`DROP TABLE IF EXISTS farmer_payments`);
    await q.query(`
      ALTER TABLE farmer_allocations
        DROP COLUMN IF EXISTS paid_at,
        DROP COLUMN IF EXISTS arrears_settled_etb,
        DROP COLUMN IF EXISTS amount_etb,
        DROP COLUMN IF EXISTS payment_reference,
        DROP COLUMN IF EXISTS payment_status,
        DROP COLUMN IF EXISTS payment_method
    `);
    await q.query(`ALTER TABLE fertilizer_types DROP COLUMN IF EXISTS price_etb_per_qtl`);
  }
}
