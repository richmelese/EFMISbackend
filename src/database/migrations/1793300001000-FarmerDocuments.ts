import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 2 Stage C (REQ-1.1-002, REQ-1.1-005): farmer documents belong to the farmer (foreign key), carry the farmer's
 * consent (who recorded it, when, which consent text), a land certificate belongs to a farm, and a document is ACTIVE,
 * REPLACED by a newer upload of its type, WITHDRAWN (the farmer withdrew consent; hidden, deleted when its retention
 * ends) or DELETED (the file is gone).
 *
 * - Duplicate detection only compares active documents (a replaced photo may be uploaded again later).
 * - `sha256` is taken over the file's bytes from this stage on; existing rows hold the hash of the base64 text until
 *   `npm run documents:rehash` recomputes them from MinIO (PRODUCTION.md).
 * - `version_id` and `retain_until` of the stored object are kept, so a withdrawn document can be deleted exactly when
 *   its write-once retention ends. Existing rows: version unknown, retention 7 years from upload (as applied).
 * - `farmers.consent_withdrawn_at` records when a farmer withdrew consent.
 */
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
    // existing land certificates belong to the farmer's farm when there is exactly one
    await q.query(`
      UPDATE farmer_documents d SET farm_id = (SELECT p.id FROM farms p WHERE p.farmer_id = d.farmer_id)
       WHERE d.doc_type = 'LAND_CERTIFICATE' AND (SELECT count(*) FROM farms p WHERE p.farmer_id = d.farmer_id) = 1`);

    await q.query(`ALTER TABLE "farmer_documents" ADD "status" character varying(20) NOT NULL DEFAULT 'ACTIVE'`);
    await q.query(`ALTER TABLE "farmer_documents" ADD CONSTRAINT "CHK_farmer_documents_status" CHECK ("status" IN ('ACTIVE', 'REPLACED', 'WITHDRAWN', 'DELETED'))`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "replaced_by" character varying(40)`);
    await q.query(`ALTER TABLE "farmer_documents" ADD "status_changed_at" TIMESTAMP WITH TIME ZONE`);
    // an older photo / ID side of the same farmer was in effect replaced by the newer one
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

  /** Name of the unique sha256 index TypeORM generated in the initial schema. */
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
    // only one row per hash can come back under the global unique index: drop the hash of non-active duplicates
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
