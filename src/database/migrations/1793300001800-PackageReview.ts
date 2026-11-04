import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 5 Stage B (REQ-1.2-003, REQ-1.2-004): woreda and zone review of demand packages.
 *  - demand_package_members.released_at: a returned package gives its members back (the farmers' requests to the
 *    kebele's next revision, the kebele packages to the woreda's re-review); a request / child package is in one
 *    unreleased membership only
 *  - demand_packages.decided_at / decided_by: when the reviewer approved or returned the package
 *  - one active (OPEN, HELD or DISPUTED) woreda / zone package per unit and season
 *  - demand_package_adjustments: every adjustment of a member's quantity, with its mandatory justification
 *  - demand_package_versions: a package's lines before and after each change (version history)
 */
export class PackageReview1793300001800 implements MigrationInterface {
  name = 'PackageReview1793300001800';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "demand_package_members" ADD COLUMN "released_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`DROP INDEX "uq_demand_package_members_submission"`);
    await q.query(`DROP INDEX "uq_demand_package_members_child"`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_members_submission" ON "demand_package_members" ("submission_id") WHERE submission_id IS NOT NULL AND released_at IS NULL`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_members_child" ON "demand_package_members" ("child_package_id") WHERE child_package_id IS NOT NULL AND released_at IS NULL`);

    await q.query(`ALTER TABLE "demand_packages" ADD COLUMN "decided_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`ALTER TABLE "demand_packages" ADD COLUMN "decided_by" character varying(40)`);
    await q.query(`ALTER TABLE "demand_packages" ADD CONSTRAINT "FK_demand_packages_decided_by" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_packages_active_review" ON "demand_packages" ("admin_unit_id", "season_id")
      WHERE unit_type <> 'KEBELE' AND status IN ('OPEN', 'HELD', 'DISPUTED')`);

    await q.query(`
      CREATE TABLE "demand_package_adjustments" (
        "id" BIGSERIAL NOT NULL,
        "package_id" character varying(60) NOT NULL,
        "member_package_id" character varying(60) NOT NULL,
        "fertilizer_type" character varying(40) NOT NULL,
        "from_qtl" numeric(14,2) NOT NULL,
        "to_qtl" numeric(14,2) NOT NULL,
        "change_pct" numeric(9,2),
        "justification" text NOT NULL,
        "level" character varying(20) NOT NULL,
        "version" integer NOT NULL,
        "author_id" character varying(40),
        "author_name" character varying(160) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_demand_package_adjustments" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_package_adjustments_package" FOREIGN KEY ("package_id") REFERENCES "demand_packages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_demand_package_adjustments_member" FOREIGN KEY ("member_package_id") REFERENCES "demand_packages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_demand_package_adjustments_author" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "CHK_demand_package_adjustments_level" CHECK ("level" IN ('WOREDA', 'ZONE')),
        CONSTRAINT "CHK_demand_package_adjustments_justification" CHECK (length(trim("justification")) > 0)
      )
    `);
    await q.query(`CREATE INDEX "idx_demand_package_adjustments_package" ON "demand_package_adjustments" ("package_id")`);
    await q.query(`CREATE INDEX "idx_demand_package_adjustments_member" ON "demand_package_adjustments" ("member_package_id")`);

    await q.query(`
      CREATE TABLE "demand_package_versions" (
        "id" BIGSERIAL NOT NULL,
        "package_id" character varying(60) NOT NULL,
        "version" integer NOT NULL,
        "reason" character varying(30) NOT NULL,
        "adjustment_id" bigint,
        "lines_before" jsonb NOT NULL,
        "lines_after" jsonb NOT NULL,
        "created_by" character varying(40),
        "created_by_name" character varying(160) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_demand_package_versions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_demand_package_versions_package" FOREIGN KEY ("package_id") REFERENCES "demand_packages"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_demand_package_versions_adjustment" FOREIGN KEY ("adjustment_id") REFERENCES "demand_package_adjustments"("id") ON DELETE SET NULL
      )
    `);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_versions_package_version" ON "demand_package_versions" ("package_id", "version")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "demand_package_versions"`);
    await q.query(`DROP TABLE "demand_package_adjustments"`);
    await q.query(`DROP INDEX "uq_demand_packages_active_review"`);
    await q.query(`ALTER TABLE "demand_packages" DROP CONSTRAINT "FK_demand_packages_decided_by"`);
    await q.query(`ALTER TABLE "demand_packages" DROP COLUMN "decided_by"`);
    await q.query(`ALTER TABLE "demand_packages" DROP COLUMN "decided_at"`);
    // released memberships cannot all come back under the stricter indexes: drop them first
    await q.query(`DELETE FROM "demand_package_members" WHERE released_at IS NOT NULL`);
    await q.query(`DROP INDEX "uq_demand_package_members_submission"`);
    await q.query(`DROP INDEX "uq_demand_package_members_child"`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_members_submission" ON "demand_package_members" ("submission_id") WHERE submission_id IS NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX "uq_demand_package_members_child" ON "demand_package_members" ("child_package_id") WHERE child_package_id IS NOT NULL`);
    await q.query(`ALTER TABLE "demand_package_members" DROP COLUMN "released_at"`);
  }
}
