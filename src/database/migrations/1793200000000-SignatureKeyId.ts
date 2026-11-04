import { MigrationInterface, QueryRunner } from 'typeorm';

export class SignatureKeyId1793200000000 implements MigrationInterface {
  name = 'SignatureKeyId1793200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "signatures" ADD COLUMN "key_id" character varying(20) NOT NULL DEFAULT 'jwt-legacy'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "signatures" DROP COLUMN "key_id"`);
  }
}
