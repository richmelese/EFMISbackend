import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 3 Stage A (REQ-1.1-001, REQ-1.1-006, REQ-1.2-001): Seasonal Demand Capture schema & migration.
 *
 * - Decouples seasonal demand from the farmer's permanent identity.
 * - Creates `demand_submissions` (one per farmer per season) and `demand_lines` (per fertilizer type).
 * - Migrates existing rows from `farmer_demands` and `farmers.season`.
 * - Drops flat `season` column from `farmers` after verifying backfill row counts.
 *   (`approval_level` stays on `farmers` until Phase 4-6 migrates each review tier to workflow).
 */
export class SeasonalDemandSubmissions1793300001200 implements MigrationInterface {
  name = 'SeasonalDemandSubmissions1793300001200';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "demand_submissions" (
        "id" character varying(60) NOT NULL,
        "farmer_id" character varying(40) NOT NULL,
        "season_id" character varying(40) NOT NULL,
        "admin_unit_id" character varying(40) NOT NULL,
        "status" character varying(30) NOT NULL DEFAULT 'DRAFT',
        "quality_flags" jsonb NOT NULL DEFAULT '[]',
        "notes" text,
        "total_requested_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "total_recommended_qtl" numeric(10,2) NOT NULL DEFAULT 0,
        "total_approved_qtl" numeric(10,2) DEFAULT 0,
        "submitted_at" TIMESTAMP WITH TIME ZONE,
        "submitted_by" character varying(40),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_demand_submissions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_submissions_farmer" FOREIGN KEY ("farmer_id") REFERENCES "farmers"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_demand_submissions_season" FOREIGN KEY ("season_id") REFERENCES "seasons"("id"),
        CONSTRAINT "FK_demand_submissions_admin_unit" FOREIGN KEY ("admin_unit_id") REFERENCES "admin_units"("id"),
        CONSTRAINT "FK_demand_submissions_submitted_by" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "CHK_demand_submissions_status" CHECK ("status" IN ('DRAFT', 'SUBMITTED', 'KEBELE_APPROVED', 'REVISION_REQUESTED', 'REJECTED'))
      )
    `);

    await q.query(`CREATE UNIQUE INDEX "uq_demand_submissions_farmer_season" ON "demand_submissions" ("farmer_id", "season_id")`);
    await q.query(`CREATE INDEX "idx_demand_submissions_admin_unit_season_status" ON "demand_submissions" ("admin_unit_id", "season_id", "status")`);

    await q.query(`
      CREATE TABLE "demand_lines" (
        "id" character varying(60) NOT NULL,
        "submission_id" character varying(60) NOT NULL,
        "fertilizer_type" character varying(40) NOT NULL,
        "requested_qtl" numeric(10,2) NOT NULL,
        "recommended_qtl" numeric(10,2) NOT NULL,
        "approved_qtl" numeric(10,2),
        "quality_flags" jsonb NOT NULL DEFAULT '[]',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_demand_lines" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_lines_submission" FOREIGN KEY ("submission_id") REFERENCES "demand_submissions"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_demand_lines_fertilizer_type" CHECK ("fertilizer_type" IN ('UREA', 'DAP', 'NPS_B', 'NPK_ZN', 'NPSB', 'NPS'))
      )
    `);

    await q.query(`CREATE INDEX "idx_demand_lines_submission_id" ON "demand_lines" ("submission_id")`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_lines_submission_type" ON "demand_lines" ("submission_id", "fertilizer_type")`);

    // Backfill existing demand lines from farmer_demands + farmers
    await q.query(`
      INSERT INTO "demand_submissions" (
        "id", "farmer_id", "season_id", "admin_unit_id", "status", "quality_flags", "notes",
        "total_requested_qtl", "total_recommended_qtl", "total_approved_qtl", "submitted_at", "submitted_by", "created_at", "updated_at"
      )
      SELECT
        regexp_replace(f.id, '^FARM-', 'SUB-'),
        f.id,
        coalesce(s.id, (SELECT id FROM seasons WHERE is_current LIMIT 1), 'MEHER-2026'),
        f.admin_unit_id,
        CASE
          WHEN f.approval_level ~* 'Approved' THEN 'KEBELE_APPROVED'
          WHEN f.approval_level ~* 'Revision' THEN 'REVISION_REQUESTED'
          WHEN f.approval_level ~* 'Reject' THEN 'REJECTED'
          ELSE 'SUBMITTED'
        END,
        '[]'::jsonb,
        f.notes,
        coalesce(agg.req, 0),
        coalesce(agg.rec, 0),
        agg.app,
        f.created_at,
        f.da_user_id,
        f.created_at,
        f.updated_at
      FROM farmers f
      LEFT JOIN seasons s ON s.name = f.season OR s.id = f.season
      LEFT JOIN (
        SELECT
          farmer_id,
          round(sum(requested_qtl)::numeric, 2) AS req,
          round(sum(recommended_qtl)::numeric, 2) AS rec,
          round(sum(approved_qtl)::numeric, 2) AS app
        FROM farmer_demands
        GROUP BY farmer_id
      ) agg ON agg.farmer_id = f.id
      WHERE EXISTS (SELECT 1 FROM farmer_demands fd WHERE fd.farmer_id = f.id)
      ON CONFLICT ("farmer_id", "season_id") DO NOTHING
    `);

    await q.query(`
      INSERT INTO "demand_lines" (
        "id", "submission_id", "fertilizer_type", "requested_qtl", "recommended_qtl", "approved_qtl", "quality_flags", "created_at", "updated_at"
      )
      SELECT
        regexp_replace(fd.farmer_id, '^FARM-', 'LINE-') || '-' || (CASE WHEN fd.type = 'NPSB' OR fd.type = 'NPS' THEN 'NPS_B' ELSE fd.type END),
        regexp_replace(fd.farmer_id, '^FARM-', 'SUB-'),
        CASE WHEN fd.type = 'NPSB' OR fd.type = 'NPS' THEN 'NPS_B' ELSE fd.type END,
        round(fd.requested_qtl::numeric, 2),
        round(fd.recommended_qtl::numeric, 2),
        CASE WHEN fd.approved_qtl IS NOT NULL THEN round(fd.approved_qtl::numeric, 2) ELSE NULL END,
        CASE WHEN fd.status = 'FLAGGED_ANOMALY' THEN '[{"code":"ANOMALY","severity":"WARNING"}]'::jsonb ELSE '[]'::jsonb END,
        f.created_at,
        f.updated_at
      FROM farmer_demands fd
      JOIN farmers f ON f.id = fd.farmer_id
      ON CONFLICT ("submission_id", "fertilizer_type") DO NOTHING
    `);

    const [counts] = await q.query(`
      SELECT
        (SELECT count(DISTINCT farmer_id) FROM farmer_demands)::int AS legacy_farmers,
        (SELECT count(*) FROM demand_submissions)::int AS submissions,
        (SELECT count(*) FROM farmer_demands)::int AS legacy_demands,
        (SELECT count(*) FROM demand_lines)::int AS lines
    `);

    if (counts.legacy_farmers !== counts.submissions || counts.legacy_demands !== counts.lines) {
      throw new Error(`Demand backfill mismatch: ${JSON.stringify(counts)}`);
    }

    // Drop legacy flat season column from farmers
    await q.query(`ALTER TABLE "farmers" DROP COLUMN "season"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmers" ADD "season" character varying(40)`);
    await q.query(`
      UPDATE "farmers" f
      SET "season" = coalesce(s.name, 'Meher 2026')
      FROM "demand_submissions" ds
      LEFT JOIN "seasons" s ON s.id = ds.season_id
      WHERE ds.farmer_id = f.id
    `);
    await q.query(`UPDATE "farmers" SET "season" = 'Meher 2026' WHERE "season" IS NULL`);
    await q.query(`ALTER TABLE "farmers" ALTER COLUMN "season" SET NOT NULL`);

    await q.query(`DROP TABLE "demand_lines"`);
    await q.query(`DROP TABLE "demand_submissions"`);
  }
}

