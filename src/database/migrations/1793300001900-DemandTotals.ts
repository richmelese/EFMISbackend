import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 5 Stage C (REQ-1.2-001, REQ-INT-006): real demand totals.
 *  - demand_totals: per unit (kebele → national), season, stage and fertilizer type ('ALL' = every type, with the
 *    distinct farmer count): quintals and farmers. Stages: KEBELE_APPROVED (requests the kebele approved),
 *    WOREDA_APPROVED (kebele packages the woreda approved, after its adjustments), ZONE_APPROVED (woreda packages the
 *    zone approved, after its adjustments). Kept up to date by event; rebuilt nightly.
 *  - demand_totals_checks: every nightly rebuild with the differences between stored and recomputed totals.
 * The totals are filled by TotalsService (at start-up for seasons without totals, then by event and nightly).
 */
export class DemandTotals1793300001900 implements MigrationInterface {
  name = 'DemandTotals1793300001900';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "demand_totals" (
        "season_id" character varying(40) NOT NULL,
        "unit_id" character varying(40) NOT NULL,
        "stage" character varying(20) NOT NULL,
        "fertilizer_type" character varying(40) NOT NULL,
        "unit_type" character varying(20) NOT NULL,
        "parent_unit_id" character varying(40),
        "quintals" numeric(16,2) NOT NULL DEFAULT 0,
        "farmer_count" integer NOT NULL DEFAULT 0,
        "last_event_at" TIMESTAMP WITH TIME ZONE,
        "last_rebuild_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_demand_totals" PRIMARY KEY ("season_id", "unit_id", "stage", "fertilizer_type"),
        CONSTRAINT "FK_demand_totals_season" FOREIGN KEY ("season_id") REFERENCES "seasons"("id"),
        CONSTRAINT "FK_demand_totals_unit" FOREIGN KEY ("unit_id") REFERENCES "admin_units"("id"),
        CONSTRAINT "CHK_demand_totals_stage" CHECK ("stage" IN ('KEBELE_APPROVED', 'WOREDA_APPROVED', 'ZONE_APPROVED'))
      )
    `);
    await q.query(`CREATE INDEX "idx_demand_totals_season_parent" ON "demand_totals" ("season_id", "parent_unit_id", "stage")`);

    await q.query(`
      CREATE TABLE "demand_totals_checks" (
        "id" BIGSERIAL NOT NULL,
        "season_id" character varying(40) NOT NULL,
        "run_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "duration_ms" integer NOT NULL,
        "row_count" integer NOT NULL,
        "difference_count" integer NOT NULL,
        "differences" jsonb NOT NULL DEFAULT '[]',
        CONSTRAINT "PK_demand_totals_checks" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_totals_checks_season" FOREIGN KEY ("season_id") REFERENCES "seasons"("id")
      )
    `);
    await q.query(`CREATE INDEX "idx_demand_totals_checks_season" ON "demand_totals_checks" ("season_id", "run_at")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "demand_totals_checks"`);
    await q.query(`DROP TABLE "demand_totals"`);
  }
}
