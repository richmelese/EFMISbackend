import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 5 Stage A (REQ-1.2-001, REQ-1.2-003): demand packages. A kebele's approved demand leaves the kebele as one
 * package per season (with revisions for later approvals); woreda and zone packages follow in Stage B.
 *  - demand_packages: one row per unit + season + revision; at most one OPEN package per unit and season
 *  - demand_package_members: the requests (kebele) or child packages (woreda / zone); a request is in one package only
 *  - demand_package_lines: package totals per fertilizer type
 * Backfill: one OPEN revision-1 package per kebele + season that already has KEBELE_APPROVED requests (members are
 * taken when the package is submitted).
 */
export class DemandPackages1793300001700 implements MigrationInterface {
  name = 'DemandPackages1793300001700';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "demand_packages" (
        "id" character varying(60) NOT NULL,
        "unit_type" character varying(20) NOT NULL,
        "admin_unit_id" character varying(40) NOT NULL,
        "season_id" character varying(40) NOT NULL,
        "revision" integer NOT NULL,
        "status" character varying(30) NOT NULL DEFAULT 'OPEN',
        "parent_package_id" character varying(60),
        "workflow_case_id" character varying(40),
        "member_count" integer NOT NULL DEFAULT 0,
        "total_approved_qtl" numeric(14,2) NOT NULL DEFAULT 0,
        "submitted_at" TIMESTAMP WITH TIME ZONE,
        "submitted_by" character varying(40),
        "auto_submitted" boolean NOT NULL DEFAULT false,
        "signature_id" character varying(40),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_demand_packages" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_packages_admin_unit" FOREIGN KEY ("admin_unit_id") REFERENCES "admin_units"("id"),
        CONSTRAINT "FK_demand_packages_season" FOREIGN KEY ("season_id") REFERENCES "seasons"("id"),
        CONSTRAINT "FK_demand_packages_parent" FOREIGN KEY ("parent_package_id") REFERENCES "demand_packages"("id"),
        CONSTRAINT "FK_demand_packages_submitted_by" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "CHK_demand_packages_unit_type" CHECK ("unit_type" IN ('KEBELE', 'WOREDA', 'ZONE')),
        CONSTRAINT "CHK_demand_packages_status" CHECK ("status" IN ('OPEN', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'RETURNED', 'PARTIALLY_APPROVED', 'HELD', 'DISPUTED')),
        CONSTRAINT "CHK_demand_packages_revision" CHECK ("revision" >= 1)
      )
    `);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_packages_unit_season_revision" ON "demand_packages" ("admin_unit_id", "season_id", "revision")`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_packages_open" ON "demand_packages" ("admin_unit_id", "season_id") WHERE status = 'OPEN'`);
    await q.query(`CREATE INDEX "idx_demand_packages_parent" ON "demand_packages" ("parent_package_id")`);

    await q.query(`
      CREATE TABLE "demand_package_members" (
        "id" BIGSERIAL NOT NULL,
        "package_id" character varying(60) NOT NULL,
        "submission_id" character varying(60),
        "child_package_id" character varying(60),
        "farmer_id" character varying(40),
        "approved_qtl" numeric(14,2) NOT NULL DEFAULT 0,
        "lines" jsonb NOT NULL DEFAULT '{}',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_demand_package_members" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_package_members_package" FOREIGN KEY ("package_id") REFERENCES "demand_packages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_demand_package_members_submission" FOREIGN KEY ("submission_id") REFERENCES "demand_submissions"("id"),
        CONSTRAINT "FK_demand_package_members_child" FOREIGN KEY ("child_package_id") REFERENCES "demand_packages"("id"),
        CONSTRAINT "CHK_demand_package_members_one_kind" CHECK (("submission_id" IS NULL) <> ("child_package_id" IS NULL))
      )
    `);
    await q.query(`CREATE INDEX "idx_demand_package_members_package" ON "demand_package_members" ("package_id")`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_members_submission" ON "demand_package_members" ("submission_id") WHERE submission_id IS NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_members_child" ON "demand_package_members" ("child_package_id") WHERE child_package_id IS NOT NULL`);

    await q.query(`
      CREATE TABLE "demand_package_lines" (
        "package_id" character varying(60) NOT NULL,
        "fertilizer_type" character varying(40) NOT NULL,
        "approved_qtl" numeric(14,2) NOT NULL DEFAULT 0,
        "adjusted_qtl" numeric(14,2),
        "final_qtl" numeric(14,2) NOT NULL DEFAULT 0,
        CONSTRAINT "PK_demand_package_lines" PRIMARY KEY ("package_id", "fertilizer_type"),
        CONSTRAINT "FK_demand_package_lines_package" FOREIGN KEY ("package_id") REFERENCES "demand_packages"("id") ON DELETE CASCADE
      )
    `);

    // backfill: an OPEN package for every kebele + season with approved requests
    await q.query(`
      INSERT INTO demand_packages (id, unit_type, admin_unit_id, season_id, revision, status)
      SELECT DISTINCT 'PKG-' || ds.season_id || '-' || ds.admin_unit_id || '-R1', 'KEBELE', ds.admin_unit_id, ds.season_id, 1, 'OPEN'
      FROM demand_submissions ds JOIN admin_units u ON u.id = ds.admin_unit_id AND u.type = 'KEBELE'
      WHERE ds.status = 'KEBELE_APPROVED'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "demand_package_lines"`);
    await q.query(`DROP TABLE "demand_package_members"`);
    await q.query(`DROP TABLE "demand_packages"`);
  }
}
