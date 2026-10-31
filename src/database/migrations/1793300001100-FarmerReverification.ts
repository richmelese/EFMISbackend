import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 2 Stage D (REQ-1.1-003 "scheduled batch verification", REQ-1.1-004 "update mechanism", REQ-1.5-003 "scheduled
 * batch", "reconciliation"): pending checks are repeated, and changes in Fayda or ATI become proposals a kebele officer
 * accepts or rejects.
 *
 * - New outcomes of a repeated check: `farmers.fayda_status` FAYDA_VERIFICATION_FAILED (Fayda does not know the ID),
 *   `farms.land_cert_status` NOT_FOUND (NRLAIS does not know the certificate), `farmers.ati_status` CONFLICT (ATI
 *   holds the farmer in another kebele, or the record is linked to another farmer).
 * - `farmers.registry_checked_at`: when the farmer was last compared with the registries (the job takes the oldest).
 * - `farmer_change_proposals`: a field whose value in Fayda / ATI differs from the record; one pending proposal per
 *   farmer, field and source.
 */
export class FarmerReverification1793300001100 implements MigrationInterface {
  name = 'FarmerReverification1793300001100';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "farms" DROP CONSTRAINT "CHK_farms_land_cert_status"`);
    await q.query(`ALTER TABLE "farms" ADD CONSTRAINT "CHK_farms_land_cert_status" CHECK ("land_cert_status" IN ('VERIFIED', 'PENDING', 'NOT_FOUND'))`);
    await q.query(`ALTER TABLE "farmers" DROP CONSTRAINT "CHK_farmers_ati_status"`);
    await q.query(`ALTER TABLE "farmers" ADD CONSTRAINT "CHK_farmers_ati_status" CHECK ("ati_status" IN ('LINKED', 'NOT_FOUND', 'PENDING', 'NOT_CHECKED', 'CONFLICT'))`);
    await q.query(`ALTER TABLE "farmers" ADD "registry_checked_at" TIMESTAMP WITH TIME ZONE`);
    await q.query(`CREATE INDEX "IDX_farmers_registry_checked_at" ON "farmers" ("registry_checked_at")`);

    await q.query(`
      CREATE TABLE "farmer_change_proposals" (
        "id" SERIAL NOT NULL,
        "farmer_id" character varying(20) NOT NULL,
        "source" character varying(10) NOT NULL,
        "field" character varying(30) NOT NULL,
        "current_value" character varying(240),
        "proposed_value" character varying(240) NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'PENDING',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "decided_by" character varying(40),
        "decided_at" TIMESTAMP WITH TIME ZONE,
        "decision_comment" text,
        CONSTRAINT "PK_farmer_change_proposals" PRIMARY KEY ("id"),
        CONSTRAINT "FK_farmer_change_proposals_farmer" FOREIGN KEY ("farmer_id") REFERENCES "farmers"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_farmer_change_proposals_source" CHECK ("source" IN ('FAYDA', 'ATI')),
        CONSTRAINT "CHK_farmer_change_proposals_status" CHECK ("status" IN ('PENDING', 'ACCEPTED', 'REJECTED', 'SUPERSEDED'))
      )`);
    await q.query(`CREATE INDEX "IDX_farmer_change_proposals_farmer_id" ON "farmer_change_proposals" ("farmer_id")`);
    await q.query(`CREATE UNIQUE INDEX "uq_farmer_change_proposals_pending" ON "farmer_change_proposals" ("farmer_id", "field", "source") WHERE status = 'PENDING'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "farmer_change_proposals"`);
    await q.query(`DROP INDEX "public"."IDX_farmers_registry_checked_at"`);
    await q.query(`ALTER TABLE "farmers" DROP COLUMN "registry_checked_at"`);
    await q.query(`UPDATE farmers SET ati_status = 'PENDING' WHERE ati_status = 'CONFLICT'`);
    await q.query(`ALTER TABLE "farmers" DROP CONSTRAINT "CHK_farmers_ati_status"`);
    await q.query(`ALTER TABLE "farmers" ADD CONSTRAINT "CHK_farmers_ati_status" CHECK ("ati_status" IN ('LINKED', 'NOT_FOUND', 'PENDING', 'NOT_CHECKED'))`);
    await q.query(`UPDATE farms SET land_cert_status = 'PENDING' WHERE land_cert_status = 'NOT_FOUND'`);
    await q.query(`ALTER TABLE "farms" DROP CONSTRAINT "CHK_farms_land_cert_status"`);
    await q.query(`ALTER TABLE "farms" ADD CONSTRAINT "CHK_farms_land_cert_status" CHECK ("land_cert_status" IN ('VERIFIED', 'PENDING'))`);
    await q.query(`UPDATE farmers SET fayda_status = 'FAYDA_VERIFICATION_PENDING' WHERE fayda_status = 'FAYDA_VERIFICATION_FAILED'`);
  }
}
