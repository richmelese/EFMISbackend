import { MigrationInterface, QueryRunner } from 'typeorm';

export class RegionApprovedTotalsStage1793300002300 implements MigrationInterface {
  name = 'RegionApprovedTotalsStage1793300002300';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "demand_totals" DROP CONSTRAINT IF EXISTS "CHK_demand_totals_stage"`);
    await q.query(
      `ALTER TABLE "demand_totals" ADD CONSTRAINT "CHK_demand_totals_stage" CHECK ("stage" IN ('KEBELE_APPROVED', 'WOREDA_APPROVED', 'ZONE_APPROVED', 'REGION_APPROVED'))`
    );

    await q.query(`ALTER TABLE "demand_packages" DROP CONSTRAINT IF EXISTS "CHK_demand_packages_unit_type"`);
    await q.query(
      `ALTER TABLE "demand_packages" ADD CONSTRAINT "CHK_demand_packages_unit_type" CHECK ("unit_type" IN ('KEBELE', 'WOREDA', 'ZONE', 'REGION'))`
    );

    await q.query(`ALTER TABLE "demand_package_adjustments" DROP CONSTRAINT IF EXISTS "CHK_demand_package_adjustments_level"`);
    await q.query(
      `ALTER TABLE "demand_package_adjustments" ADD CONSTRAINT "CHK_demand_package_adjustments_level" CHECK ("level" IN ('WOREDA', 'ZONE', 'REGION'))`
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "demand_totals" WHERE "stage" = 'REGION_APPROVED'`);
    await q.query(`ALTER TABLE "demand_totals" DROP CONSTRAINT IF EXISTS "CHK_demand_totals_stage"`);
    await q.query(
      `ALTER TABLE "demand_totals" ADD CONSTRAINT "CHK_demand_totals_stage" CHECK ("stage" IN ('KEBELE_APPROVED', 'WOREDA_APPROVED', 'ZONE_APPROVED'))`
    );

    await q.query(`DELETE FROM "demand_packages" WHERE "unit_type" = 'REGION'`);
    await q.query(`ALTER TABLE "demand_packages" DROP CONSTRAINT IF EXISTS "CHK_demand_packages_unit_type"`);
    await q.query(
      `ALTER TABLE "demand_packages" ADD CONSTRAINT "CHK_demand_packages_unit_type" CHECK ("unit_type" IN ('KEBELE', 'WOREDA', 'ZONE'))`
    );

    await q.query(`DELETE FROM "demand_package_adjustments" WHERE "level" = 'REGION'`);
    await q.query(`ALTER TABLE "demand_package_adjustments" DROP CONSTRAINT IF EXISTS "CHK_demand_package_adjustments_level"`);
    await q.query(
      `ALTER TABLE "demand_package_adjustments" ADD CONSTRAINT "CHK_demand_package_adjustments_level" CHECK ("level" IN ('WOREDA', 'ZONE'))`
    );
  }
}
