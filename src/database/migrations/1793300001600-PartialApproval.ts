import { MigrationInterface, QueryRunner } from 'typeorm';

export class PartialApproval1793300001600 implements MigrationInterface {
  name = 'PartialApproval1793300001600';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "demand_submissions" DROP CONSTRAINT "CHK_demand_submissions_status"`);
    await q.query(`ALTER TABLE "demand_submissions" ADD CONSTRAINT "CHK_demand_submissions_status"
      CHECK (status IN ('DRAFT', 'SUBMITTED', 'KEBELE_APPROVED', 'REVISION_REQUESTED', 'PARTIALLY_APPROVED', 'REJECTED'))`);
    await q.query(`ALTER TABLE "demand_lines" ADD COLUMN "status" character varying(30)`);
    await q.query(`ALTER TABLE "demand_lines" ADD COLUMN "review_comment" text`);
    await q.query(`ALTER TABLE "demand_lines" ADD CONSTRAINT "CHK_demand_lines_status" CHECK (status IN ('APPROVED', 'REVISION_REQUESTED'))`);
    await q.query(`UPDATE demand_lines dl SET status = CASE ds.status WHEN 'KEBELE_APPROVED' THEN 'APPROVED' ELSE 'REVISION_REQUESTED' END
      FROM demand_submissions ds WHERE ds.id = dl.submission_id AND ds.status IN ('KEBELE_APPROVED', 'REVISION_REQUESTED')`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE demand_submissions SET status = 'REVISION_REQUESTED' WHERE status = 'PARTIALLY_APPROVED'`);
    await q.query(`ALTER TABLE "demand_lines" DROP CONSTRAINT "CHK_demand_lines_status"`);
    await q.query(`ALTER TABLE "demand_lines" DROP COLUMN "review_comment"`);
    await q.query(`ALTER TABLE "demand_lines" DROP COLUMN "status"`);
    await q.query(`ALTER TABLE "demand_submissions" DROP CONSTRAINT "CHK_demand_submissions_status"`);
    await q.query(`ALTER TABLE "demand_submissions" ADD CONSTRAINT "CHK_demand_submissions_status"
      CHECK (status IN ('DRAFT', 'SUBMITTED', 'KEBELE_APPROVED', 'REVISION_REQUESTED', 'REJECTED'))`);
  }
}
