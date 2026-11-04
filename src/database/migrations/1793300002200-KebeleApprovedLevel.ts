import { MigrationInterface, QueryRunner } from 'typeorm';

/** The farmer approval level after the kebele's approval reads 'Kebele Approved' (the woreda review shows the rest). */
export class KebeleApprovedLevel1793300002200 implements MigrationInterface {
  name = 'KebeleApprovedLevel1793300002200';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE farmers SET approval_level = 'Kebele Approved' WHERE approval_level = 'Kebele Approved • Forwarded to Woreda'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE farmers SET approval_level = 'Kebele Approved • Forwarded to Woreda' WHERE approval_level = 'Kebele Approved'`);
  }
}
