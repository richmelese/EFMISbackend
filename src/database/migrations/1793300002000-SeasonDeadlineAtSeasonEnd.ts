import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 5 decision: farmer demand is collected until the season's last day (the kebele submits its package by then;
 * open packages are submitted automatically after it). Seasons still on the earlier default deadlines — Meher 31 March,
 * Belg 30 November of the year before, Irrigation 31 August — move to their end date; a deadline changed by hand stays.
 */
export class SeasonDeadlineAtSeasonEnd1793300002000 implements MigrationInterface {
  name = 'SeasonDeadlineAtSeasonEnd1793300002000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE seasons SET collection_deadline = ends_on
      WHERE (type = 'MEHER' AND collection_deadline = make_date(year, 3, 31))
         OR (type = 'BELG' AND collection_deadline = make_date(year - 1, 11, 30))
         OR (type = 'IRRIGATION' AND collection_deadline = make_date(year, 8, 31))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE seasons SET collection_deadline = CASE type
          WHEN 'MEHER' THEN make_date(year, 3, 31)
          WHEN 'BELG' THEN make_date(year - 1, 11, 30)
          ELSE make_date(year, 8, 31) END
      WHERE collection_deadline = ends_on`);
  }
}
