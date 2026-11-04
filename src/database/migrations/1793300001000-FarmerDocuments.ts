import { MigrationInterface, QueryRunner } from 'typeorm';

export class FarmerDocuments1793300001000 implements MigrationInterface {
  name = 'FarmerDocuments1793300001000';

  public async up(q: QueryRunner): Promise<void> {
    const [orphans] = await q.query(`SELECT count(*)::int AS n FROM farmer_documents d WHERE NOT EXISTS (SELECT 1 FROM farmers f WHERE f.id = d.farmer_id)`);
    if (orphans.n > 0) throw new Error(`${orphans.n} farmer document(s) belong to no farmer; resolve them before this migration`);
    await q.query(`ALTER TABLE "farmer_documents" ADD CONSTRAINT "FK_farmer_documents_farmer" FOREIGN KEY ("farmer_id") REFERENCES "farmers"("id") ON DELETE RESTRICT`);

    await q.query(`ALTER TABLE "farmer_documents" ADD "consent_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "consent_by" character varying(40)`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "consent_text_version" character varying(40)`);
    await q.query(`UPDATE farmer_documents SET consent_at = created_at, consent_by = uploaded_by, consent_text_version = 'LEGACY' WHERE consent_given`);

    await q.query(`ALTER TABLE "farmer_documents" ADD "farm_id" character varying(20)`);
    await q.query(`ALTER TABLE "farmer_documents" ADD CONSTRAINT "FK_farmer_documents_farm" FOREIGN KEY ("farm_id") REFERENCES "farms"("id") ON DELETE RESTRICT`);
    await q.query(`
      UPDATE farmer_documents d SET farm_id = (SELECT p.id FROM farms p WHERE p.farmer_id = d.farmer_id)
       WHERE d.doc_type = 'LAND_CERTIFICATE' AND (SELECT count(*) FROM farms p WHERE p.farmer_id = d.farmer_id) = 1`);

    await q.query(`ALTER TABLE "farmer_documents" ADD "status" character varying(20) NOT NULL DEFAULT 'ACTIVE'`);
    await q.query(`ALTER TABLE "farmer_documents" ADD CONSTRAINT "CHK_farmer_documents_status" CHECK ("status" IN ('ACTIVE', 'REPLACED', 'WITHDRAWN', 'DELETED'))`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "replaced_by" character varying(40)`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "status_changed_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`
      UPDATE farmer_documents d SET status = 'REPLACED', status_changed_at = now(),
             replaced_by = (SELECT n.id FROM farmer_documents n WHERE n.farmer_id = d.farmer_id AND n.doc_type = d.doc_type
                             ORDER BY n.created_at DESC, n.id DESC LIMIT 1)
       WHERE d.doc_type IN ('PHOTO', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'KEBELE_ID')
         AND EXISTS (SELECT 1 FROM farmer_documents n WHERE n.farmer_id = d.farmer_id AND n.doc_type = d.doc_type
                       AND (n.created_at, n.id) > (d.created_at, d.id))`);

    await q.query(`ALTER TABLE "farmer_documents" ADD "version_id" character varying(200)`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "retain_until" TIMESTAMP WITH TIME ZONE`);
    await q.query(`UPDATE farmer_documents SET retain_until = created_at + interval '7 years'`);

    await q.query(`DROP INDEX "public"."${await this.uniqueShaIndex(q)}"`);
    await q.query(`CREATE UNIQUE INDEX "uq_farmer_documents_sha256_active" ON "farmer_documents" ("sha256") WHERE status = 'ACTIVE'`);
    await q.query(`CREATE INDEX "IDX_farmer_documents_sha256" ON "farmer_documents" ("sha256")`);

    await q.query(`ALTER TABLE "farmers" ADD "consent_withdrawn_at" TIMESTAMP WITH TIME ZONE`);
  }

  private async uniqueShaIndex(q: QueryRunner): Promise<string> {
    const [row] = await q.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'farmer_documents' AND indexdef ILIKE 'CREATE UNIQUE INDEX%(sha256)%'`
    );
    if (!row) throw new Error('Unique sha256 index of farmer_documents not found');
    return String(row.indexname);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farmers" DROP COLUMN "consent_withdrawn_at"`);
    await q.query(`DROP INDEX "public"."IDX_farmer_documents_sha256"`);
    await q.query(`DROP INDEX "public"."uq_farmer_documents_sha256_active"`);
    await q.query(`
      UPDATE farmer_documents d SET sha256 = left(md5(d.id) || md5(d.id), 64)
       WHERE d.status <> 'ACTIVE' AND EXISTS (SELECT 1 FROM farmer_documents a WHERE a.sha256 = d.sha256 AND a.id <> d.id AND a.status = 'ACTIVE')`);
    await q.query(`CREATE UNIQUE INDEX "IDX_farmer_documents_sha256_unique" ON "farmer_documents" ("sha256")`);
    for (const col of ['retain_until', 'version_id', 'status_changed_at', 'replaced_by']) await q.query(`ALTER TABLE "farmer_documents" DROP COLUMN "${col}"`);
    await q.query(`ALTER TABLE "farmer_documents" DROP CONSTRAINT "CHK_farmer_documents_status"`);
    await q.query(`ALTER TABLE "farmer_documents" DROP COLUMN "status"`);
    await q.query(`ALTER TABLE "farmer_documents" DROP CONSTRAINT "FK_farmer_documents_farm"`);
    await q.query(`ALTER TABLE "farmer_documents" DROP COLUMN "farm_id"`);
    for (const col of ['consent_text_version', 'consent_by', 'consent_at']) await q.query(`ALTER TABLE "farmer_documents" DROP COLUMN "${col}"`);
    await q.query(`ALTER TABLE "farmer_documents" DROP CONSTRAINT "FK_farmer_documents_farmer"`);
  }
}
