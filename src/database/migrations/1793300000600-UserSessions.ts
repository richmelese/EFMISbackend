import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 1 Stage C: server-side sessions (inactivity timeout, concurrent-session limit, "my sessions"). Tokens issued
 * before this migration have no session row, so their holders sign in again once.
 */
export class UserSessions1793300000600 implements MigrationInterface {
  name = 'UserSessions1793300000600';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "user_sessions" (
        "id" character varying(60) NOT NULL,
        "user_id" character varying(40) NOT NULL,
        "method" character varying(30) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "last_activity_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "ip" character varying(60),
        "user_agent" character varying(300),
        "revoked_at" TIMESTAMP WITH TIME ZONE,
        "revoked_reason" character varying(30),
        CONSTRAINT "PK_user_sessions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_user_sessions_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await q.query(`CREATE INDEX "IDX_user_sessions_user_active" ON "user_sessions" ("user_id", "revoked_at")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "user_sessions"`);
  }
}
