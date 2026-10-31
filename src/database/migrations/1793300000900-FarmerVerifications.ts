import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 2 Stage B (REQ-1.1-003, REQ-1.1-004, REQ-1.5-003): identity and land checks against Fayda, NRLAIS and the ATI
 * farmer registry.
 *
 * - `farmer_verifications` logs every check (Fayda, NRLAIS, ATI): input, result, reason, source, user, and the farmer
 *   once known. It replaces `fayda_verifications`, whose rows are carried over (linked to the farmer holding the
 *   Fayda ID where there is one).
 * - `farms.land_cert_status` (VERIFIED / PENDING) replaces the `land_cert_verified` flag, so a certificate NRLAIS
 *   could not be asked about yet is "pending" rather than "not verified".
 * - `farmers.ati_farmer_id` links a farmer to their ATI registry record (one EFMIS farmer per ATI record);
 *   `farmers.ati_status` is LINKED, NOT_FOUND, PENDING (registry unavailable) or NOT_CHECKED (registered before
 *   this stage; checked by the batch in Stage D).
 */
export class FarmerVerifications1793300000900 implements MigrationInterface {
  name = 'FarmerVerifications1793300000900';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "farmer_verifications" (
        "id" BIGSERIAL NOT NULL,
        "farmer_id" character varying(20),
        "kind" character varying(10) NOT NULL,
        "subject" character varying(80) NOT NULL,
        "result" character varying(30) NOT NULL,
        "reason" text,
        "source" character varying(20) NOT NULL,
        "user_id" character varying(40),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_farmer_verifications" PRIMARY KEY ("id"),
        CONSTRAINT "FK_farmer_verifications_farmer" FOREIGN KEY ("farmer_id") REFERENCES "farmers"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_farmer_verifications_kind" CHECK ("kind" IN ('FAYDA', 'NRLAIS', 'ATI'))
      )`);
    await q.query(`CREATE INDEX "IDX_farmer_verifications_farmer_id" ON "farmer_verifications" ("farmer_id")`);
    await q.query(`CREATE INDEX "IDX_farmer_verifications_subject" ON "farmer_verifications" ("kind", "subject")`);
    await q.query(`
      INSERT INTO farmer_verifications (farmer_id, kind, subject, result, reason, source, user_id, created_at)
      SELECT (SELECT f.id FROM farmers f WHERE f.fayda_id = v.fayda_id ORDER BY f.deleted, f.id LIMIT 1), 'FAYDA', v.fayda_id,
             CASE WHEN v.success THEN 'VERIFIED'
                  WHEN v.reason = 'API_UNAVAILABLE' THEN 'UNAVAILABLE'
                  WHEN v.reason = 'INVALID_ID' THEN 'INVALID'
                  WHEN v.reason = 'DATA_MISMATCH' THEN 'MISMATCH'
                  ELSE coalesce(v.reason, 'UNKNOWN') END,
             v.reason, 'LEGACY', v.user_id, v.created_at
        FROM fayda_verifications v ORDER BY v.id`);
    await q.query(`DROP TABLE "fayda_verifications"`);

    await q.query(`ALTER TABLE "farms" ADD "land_cert_status" character varying(20) NOT NULL DEFAULT 'PENDING'`);
    await q.query(`UPDATE farms SET land_cert_status = CASE WHEN land_cert_verified THEN 'VERIFIED' ELSE 'PENDING' END`);
    await q.query(`ALTER TABLE "farms" ADD CONSTRAINT "CHK_farms_land_cert_status" CHECK ("land_cert_status" IN ('VERIFIED', 'PENDING'))`);
    await q.query(`ALTER TABLE "farms" DROP COLUMN "land_cert_verified"`);

    await q.query(`ALTER TABLE "farmers" ADD "ati_farmer_id" character varying(40)`);
    await q.query(`ALTER TABLE "farmers" ADD "ati_status" character varying(20) NOT NULL DEFAULT 'NOT_CHECKED'`);
    await q.query(`ALTER TABLE "farmers" ADD CONSTRAINT "CHK_farmers_ati_status" CHECK ("ati_status" IN ('LINKED', 'NOT_FOUND', 'PENDING', 'NOT_CHECKED'))`);
    await q.query(`CREATE UNIQUE INDEX "uq_farmers_ati_active" ON "farmers" ("ati_farmer_id") WHERE ati_farmer_id IS NOT NULL AND deleted = false`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "public"."uq_farmers_ati_active"`);
    await q.query(`ALTER TABLE "farmers" DROP CONSTRAINT "CHK_farmers_ati_status"`);
    await q.query(`ALTER TABLE "farmers" DROP COLUMN "ati_status"`);
    await q.query(`ALTER TABLE "farmers" DROP COLUMN "ati_farmer_id"`);

    await q.query(`ALTER TABLE "farms" ADD "land_cert_verified" boolean NOT NULL DEFAULT false`);
    await q.query(`UPDATE farms SET land_cert_verified = (land_cert_status = 'VERIFIED')`);
    await q.query(`ALTER TABLE "farms" DROP CONSTRAINT "CHK_farms_land_cert_status"`);
    await q.query(`ALTER TABLE "farms" DROP COLUMN "land_cert_status"`);

    await q.query(`
      CREATE TABLE "fayda_verifications" ("id" SERIAL NOT NULL, "fayda_id" character varying(40) NOT NULL, "user_id" character varying(40),
        "success" boolean NOT NULL, "reason" character varying(40), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_fayda_verifications" PRIMARY KEY ("id"))`);
    await q.query(`
      INSERT INTO fayda_verifications (fayda_id, user_id, success, reason, created_at)
      SELECT left(subject, 40), user_id, result = 'VERIFIED',
             left(coalesce(reason, CASE result WHEN 'UNAVAILABLE' THEN 'API_UNAVAILABLE' WHEN 'INVALID' THEN 'INVALID_ID'
                                               WHEN 'MISMATCH' THEN 'DATA_MISMATCH' ELSE result END), 40), created_at
        FROM farmer_verifications WHERE kind = 'FAYDA' ORDER BY id`);
    await q.query(`DROP TABLE "farmer_verifications"`);
  }
}
