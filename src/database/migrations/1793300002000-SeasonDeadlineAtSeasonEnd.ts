import { MigrationInterface, QueryRunner } from 'typeorm';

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
