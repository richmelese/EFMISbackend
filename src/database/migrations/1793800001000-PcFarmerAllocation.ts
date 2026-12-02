import { MigrationInterface, QueryRunner } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { ensureKebelePcs } from '../../modules/admin-units/pc-provision';

/** PC link on farmers, farmer-level allocations, PC carry-over, and one PC (with a login) per kebele. */
export class PcFarmerAllocation1793800001000 implements MigrationInterface {
  name = 'PcFarmerAllocation1793800001000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmers" ADD COLUMN IF NOT EXISTS "pc_id" varchar(40)`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_farmers_pc_id" ON "farmers" ("pc_id")`);

    await q.query(`
      ALTER TABLE "quota_allocations"
        ADD COLUMN IF NOT EXISTS "carry_over_npsb_mt" double precision NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "carry_over_urea_mt" double precision NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "carry_over_other_mt" double precision NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "farmers_allocated_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "farmers_allocated_by" varchar(160)
    `);

    await q.query(`
      CREATE TABLE IF NOT EXISTS "farmer_allocations" (
        "id" varchar(80) PRIMARY KEY,
        "allocation_id" varchar(40) NOT NULL,
        "farmer_id" varchar(40) NOT NULL,
        "season" varchar(40) NOT NULL,
        "approved_npsb_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "approved_urea_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "approved_other_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "npsb_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "urea_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "other_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "adjusted" boolean NOT NULL DEFAULT false,
        "reason" text,
        "created_by" varchar(160),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_farmer_allocations_alloc_farmer" UNIQUE ("allocation_id", "farmer_id")
      )
    `);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_farmer_allocations_farmer" ON "farmer_allocations" ("farmer_id")`);

    // Existing databases: add the PCs now. A fresh seed calls the same function after the kebeles exist.
    await ensureKebelePcs(q, bcrypt.hashSync('Password123!', 10), bcrypt.hashSync('1234', 10));
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "farmer_allocations"`);
    await q.query(`
      ALTER TABLE "quota_allocations"
        DROP COLUMN IF EXISTS "farmers_allocated_by",
        DROP COLUMN IF EXISTS "farmers_allocated_at",
        DROP COLUMN IF EXISTS "carry_over_other_mt",
        DROP COLUMN IF EXISTS "carry_over_urea_mt",
        DROP COLUMN IF EXISTS "carry_over_npsb_mt"
    `);
    await q.query(`DROP INDEX IF EXISTS "IDX_farmers_pc_id"`);
    await q.query(`ALTER TABLE "farmers" DROP COLUMN IF EXISTS "pc_id"`);
  }
}
