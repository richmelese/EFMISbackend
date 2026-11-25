import { MigrationInterface, QueryRunner } from 'typeorm';

export class QuotaMeetings1793400002000 implements MigrationInterface {
  name = 'QuotaMeetings1793400002000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "quota_meetings" (
        "id" character varying(40) NOT NULL,
        "season" character varying(40) NOT NULL,
        "title" character varying(200) NOT NULL,
        "agenda" text NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'SCHEDULED',
        "scheduled_at" TIMESTAMP WITH TIME ZONE,
        "concluded_at" TIMESTAMP WITH TIME ZONE,
        "attendees" jsonb NOT NULL DEFAULT '[]',
        "agreed_adjustments" jsonb NOT NULL DEFAULT '[]',
        "minutes" text,
        "meeting_url" text,
        "created_by" character varying(160),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_quota_meetings_id" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_quota_meetings_season" ON "quota_meetings" ("season")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "quota_meetings"`);
  }
}
