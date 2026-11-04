import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditUnitAndValues1793300000700 implements MigrationInterface {
  name = 'AuditUnitAndValues1793300000700';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "audit_log" ADD "unit_id" character varying(40)`);
    await q.query(`ALTER TABLE "audit_log" ADD "old_values" text`);
    await q.query(`ALTER TABLE "audit_log" ADD "new_values" text`);
    await q.query(`ALTER TABLE "audit_log" ADD "hash_version" smallint NOT NULL DEFAULT 1`);
    await q.query(`CREATE INDEX "IDX_audit_log_unit_id" ON "audit_log" ("unit_id")`);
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
