import { MigrationInterface, QueryRunner } from 'typeorm';
import { applyRegionBoundaries } from '../../modules/admin-units/region-boundaries';

export class RegionBoundaries1793300002600 implements MigrationInterface {
  name = 'RegionBoundaries1793300002600';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "admin_unit_boundaries" (
        "unit_id" character varying(40) NOT NULL,
        "geometry" jsonb NOT NULL,
        "min_lng" double precision NOT NULL,
        "min_lat" double precision NOT NULL,
        "max_lng" double precision NOT NULL,
        "max_lat" double precision NOT NULL,
        "source" character varying(80) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_admin_unit_boundaries" PRIMARY KEY ("unit_id"),
        CONSTRAINT "FK_admin_unit_boundaries_unit" FOREIGN KEY ("unit_id") REFERENCES "admin_units"("id") ON DELETE CASCADE
      )`);
    // A fresh database is filled by the seed (an empty regions table is how it knows to seed), so only an existing one is changed here.
    const [{ n }] = (await q.query(`SELECT count(*)::int AS n FROM regions`)) as Array<{ n: number }>;
    if (n > 0) await applyRegionBoundaries(q);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "admin_unit_boundaries"`);
  }
}
