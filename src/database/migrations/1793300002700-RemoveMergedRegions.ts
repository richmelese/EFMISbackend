import { MigrationInterface, QueryRunner } from 'typeorm';
import { applyRegionBoundaries } from '../../modules/admin-units/region-boundaries';
import { backfillReportRegionUnits } from '../../modules/reports/report-region-units';

/** Regions to remove: the merged demo region (now separate regions) and the duplicate South Ethiopia added by the previous migration. */
const REMOVE = ['REG-OTHER', 'REG-SOUTH-ETHIOPIA'];

export class RemoveMergedRegions1793300002700 implements MigrationInterface {
  name = 'RemoveMergedRegions1793300002700';

  public async up(q: QueryRunner): Promise<void> {
    // A fresh database is filled by the seed, which already has the final regions.
    const [{ n }] = (await q.query(`SELECT count(*)::int AS n FROM regions`)) as Array<{ n: number }>;
    if (n === 0) return;

    for (const id of REMOVE) {
      const [{ zones, users, farmers }] = (await q.query(
        `SELECT (SELECT count(*)::int FROM zones WHERE region_id = $1) AS zones,
                (SELECT count(*)::int FROM users u JOIN admin_units a ON a.id = u.admin_unit_id WHERE a.path <@ (SELECT path FROM admin_units WHERE id = $1)) AS users,
                (SELECT count(*)::int FROM farmers f JOIN admin_units a ON a.id = f.admin_unit_id WHERE a.path <@ (SELECT path FROM admin_units WHERE id = $1)) AS farmers`,
        [id]
      )) as Array<{ zones: number; users: number; farmers: number }>;
      if (zones || users || farmers) {
        throw new Error(`Cannot remove region ${id}: it still has ${zones} zone(s), ${users} user(s) and ${farmers} farmer(s). Move them first.`);
      }
      // Derived or demo figures that belong to the region itself
      await q.query(`DELETE FROM demand_totals WHERE unit_id = $1`, [id]);
      await q.query(`DELETE FROM nsis_soil_profiles WHERE region_id = $1`, [id]);
      await q.query(`DELETE FROM quota_allocations WHERE region_id = $1`, [id]);
      await q.query(`DELETE FROM admin_units WHERE id = $1`, [id]);
      await q.query(`DELETE FROM regions WHERE id = $1`, [id]);
    }

    // REG-SOUTH becomes the South Ethiopia region (its only zone, Wolaita, is in South Ethiopia)
    await q.query(`UPDATE regions SET name = 'South Ethiopia Region' WHERE id = 'REG-SOUTH'`);
    await q.query(`UPDATE admin_units SET name = 'South Ethiopia Region' WHERE id = 'REG-SOUTH'`);

    await applyRegionBoundaries(q);
    await backfillReportRegionUnits(q);
  }

  public async down(): Promise<void> {
    // The removed demo rows cannot be restored.
  }
}
