import { MigrationInterface, QueryRunner } from 'typeorm';

/** A land certificate is optional at registration for now. The unique index ignores NULLs, so several farms may have none. */
export class LandCertOptional1793700001000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "farms" ALTER COLUMN "land_cert_number" DROP NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "farms" SET "land_cert_number" = 'NONE-' || "id" WHERE "land_cert_number" IS NULL`);
    await queryRunner.query(`ALTER TABLE "farms" ALTER COLUMN "land_cert_number" SET NOT NULL`);
  }
}
