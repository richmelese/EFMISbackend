import { MigrationInterface, QueryRunner } from 'typeorm';

/** The regional soil & demand analysis covers a whole region; zone officers no longer get it. */
export class RemoveZoneRegionalAnalysis1793800015000 implements MigrationInterface {
  name = 'RemoveZoneRegionalAnalysis1793800015000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "role_permissions" WHERE "role_id" = 'ZONE' AND "permission_key" = 'region:analyze'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT INTO "role_permissions" ("role_id", "permission_key", "granted_by") VALUES ('ZONE', 'region:analyze', 'system') ON CONFLICT DO NOTHING`
    );
  }
}
