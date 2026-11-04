import { MigrationInterface, QueryRunner } from 'typeorm';

export class ArchiveLegacyDemandAdjustments1793300002100 implements MigrationInterface {
  name = 'ArchiveLegacyDemandAdjustments1793300002100';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "demand_adjustments" RENAME TO "legacy_demand_adjustments"`);
    await q.query(`COMMENT ON TABLE "legacy_demand_adjustments" IS 'Archive of the unit-row adjustments of the woreda / zone review replaced in Phase 5 (read-only)'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`COMMENT ON TABLE "legacy_demand_adjustments" IS NULL`);
    await q.query(`ALTER TABLE "legacy_demand_adjustments" RENAME TO "demand_adjustments"`);
  }
}
