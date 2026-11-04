import { MigrationInterface, QueryRunner } from 'typeorm';

export class AllowRepeatedDocumentFiles1793300001300 implements MigrationInterface {
  name = 'AllowRepeatedDocumentFiles1793300001300';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "public"."uq_farmer_documents_sha256_active"`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE UNIQUE INDEX "uq_farmer_documents_sha256_active" ON "farmer_documents" ("sha256") WHERE status = 'ACTIVE'`);
  }
}
