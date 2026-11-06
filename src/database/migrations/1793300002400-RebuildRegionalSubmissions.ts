import { MigrationInterface, QueryRunner } from 'typeorm';

export class RebuildRegionalSubmissions1793300002400 implements MigrationInterface {
  name = 'RebuildRegionalSubmissions1793300002400';

  public async up(q: QueryRunner): Promise<void> {
    // 1. Rebuild regional_submissions table with all required columns
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "season_id" character varying(40)`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "workflow_case_id" character varying(40)`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "payload_hash" character varying(64)`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "payload_size_bytes" integer NOT NULL DEFAULT 0`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "outbox_message_id" character varying(40)`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "received_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "acknowledged_by" character varying(40)`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "withdrawn_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "withdrawn_by" character varying(40)`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "withdrawn_reason" text`);
    await q.query(`ALTER TABLE "regional_submissions" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()`);

    // Backfill season_id for any existing records
    await q.query(`
      UPDATE "regional_submissions" rs
      SET "season_id" = (SELECT id FROM seasons WHERE is_current = true LIMIT 1)
      WHERE "season_id" IS NULL
    `);

    // Add check constraint on status
    await q.query(`
      ALTER TABLE "regional_submissions" ADD CONSTRAINT "CHK_regional_submissions_status"
      CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'SUBMITTED', 'RECEIVED', 'ACKNOWLEDGED', 'RETURNED', 'WITHDRAWN', 'DELIVERY_FAILED'))
    `);

    // Drop old unique index on (region_id, version) and replace with (region_id, season_id, version)
    await q.query(`DROP INDEX IF EXISTS "IDX_3f9a0494eea6705c670b981f70"`);
    await q.query(`CREATE UNIQUE INDEX "IDX_regional_submissions_region_season_version" ON "regional_submissions" ("region_id", "season_id", "version")`);
    await q.query(`CREATE INDEX "IDX_regional_submissions_workflow_case" ON "regional_submissions" ("workflow_case_id")`);

    // 2. Create regional_submission_documents table
    await q.query(`
      CREATE TABLE IF NOT EXISTS "regional_submission_documents" (
        "id" character varying(40) NOT NULL,
        "submission_id" character varying(40) NOT NULL,
        "document_type" character varying(40) NOT NULL,
        "file_name" character varying(255) NOT NULL,
        "storage_key" character varying(255) NOT NULL,
        "mime_type" character varying(100) NOT NULL,
        "size_bytes" integer NOT NULL,
        "sha256" character varying(64) NOT NULL,
        "uploaded_by" character varying(40) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_regional_submission_documents" PRIMARY KEY ("id"),
        CONSTRAINT "FK_regional_submission_documents_submission" FOREIGN KEY ("submission_id") REFERENCES "regional_submissions"("id") ON DELETE CASCADE
      )
    `);
    await q.query(`CREATE INDEX "IDX_regional_sub_docs_submission" ON "regional_submission_documents" ("submission_id")`);

    // 3. Update storage retention check constraint to allow REGIONAL_DOCUMENTS
    await q.query(`ALTER TABLE "storage_retention_queue" DROP CONSTRAINT IF EXISTS "CHK_storage_retention_bucket"`);
    await q.query(`
      ALTER TABLE "storage_retention_queue" ADD CONSTRAINT "CHK_storage_retention_bucket"
      CHECK (bucket IN ('FARMER_DOCUMENTS', 'DRIVER_DOCUMENTS', 'DELIVERY_PROOFS', 'REGIONAL_DOCUMENTS'))
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "regional_submission_documents"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP CONSTRAINT IF EXISTS "CHK_regional_submissions_status"`);
    await q.query(`DROP INDEX IF EXISTS "IDX_regional_submissions_region_season_version"`);
    await q.query(`DROP INDEX IF EXISTS "IDX_regional_submissions_workflow_case"`);
    await q.query(`CREATE UNIQUE INDEX "IDX_3f9a0494eea6705c670b981f70" ON "regional_submissions" ("region_id", "version")`);

    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "updated_at"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "withdrawn_reason"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "withdrawn_by"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "withdrawn_at"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "acknowledged_by"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "received_at"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "outbox_message_id"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "payload_size_bytes"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "payload_hash"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "workflow_case_id"`);
    await q.query(`ALTER TABLE "regional_submissions" DROP COLUMN IF EXISTS "season_id"`);

    await q.query(`ALTER TABLE "storage_retention_queue" DROP CONSTRAINT IF EXISTS "CHK_storage_retention_bucket"`);
    await q.query(`
      ALTER TABLE "storage_retention_queue" ADD CONSTRAINT "CHK_storage_retention_bucket"
      CHECK (bucket IN ('FARMER_DOCUMENTS', 'DRIVER_DOCUMENTS', 'DELIVERY_PROOFS'))
    `);
  }
}
