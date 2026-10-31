import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 1 Stage D (REQ-1.7-002): the audit trail records the unit an action happened in and structured old / new
 * values, so an auditor can filter by unit (with its subtree) and see exactly what changed.
 *
 * The hash chain stays valid without rewriting history (the log is write-once):
 * - existing rows get hash_version = 1 and are verified with the original hashed fields, as before;
 * - rows written from now on carry hash_version = 2, whose hash also covers unit_id, old_values and new_values.
 * Adding columns does not fire the row-level immutability trigger, so no trigger is disabled here.
 */
export class AuditUnitAndValues1793300000700 implements MigrationInterface {
  name = 'AuditUnitAndValues1793300000700';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "audit_log" ADD "unit_id" character varying(40)`);
    await q.query(`ALTER TABLE "audit_log" ADD "old_values" text`);
    await q.query(`ALTER TABLE "audit_log" ADD "new_values" text`);
    await q.query(`ALTER TABLE "audit_log" ADD "hash_version" smallint NOT NULL DEFAULT 1`);
    await q.query(`CREATE INDEX "IDX_audit_log_unit_id" ON "audit_log" ("unit_id")`);
    // date-range search and the auditor dashboard ("YYYY-MM-DD HH:mm:ss" sorts as text)
    await q.query(`CREATE INDEX "IDX_audit_log_timestamp" ON "audit_log" ("timestamp")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "public"."IDX_audit_log_timestamp"`);
    await q.query(`DROP INDEX "public"."IDX_audit_log_unit_id"`);
    await q.query(`ALTER TABLE "audit_log" DROP COLUMN "hash_version"`);
    await q.query(`ALTER TABLE "audit_log" DROP COLUMN "new_values"`);
    await q.query(`ALTER TABLE "audit_log" DROP COLUMN "old_values"`);
    await q.query(`ALTER TABLE "audit_log" DROP COLUMN "unit_id"`);
  }
}
