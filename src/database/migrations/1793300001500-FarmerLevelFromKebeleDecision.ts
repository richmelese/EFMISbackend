import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Farmers whose current-season request was decided by the kebele before the decision also moved the farmer
 * (KebeleReviewService.setFarmerLevel): their approval level is set from that decision.
 */
export class FarmerLevelFromKebeleDecision1793300001500 implements MigrationInterface {
  name = 'FarmerLevelFromKebeleDecision1793300001500';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE farmers f SET approval_level = CASE ds.status
          WHEN 'KEBELE_APPROVED' THEN 'Kebele Approved • Forwarded to Woreda'
          WHEN 'REVISION_REQUESTED' THEN 'Returned for Revision'
          WHEN 'REJECTED' THEN 'Rejected by Kebele' END
      FROM demand_submissions ds JOIN seasons s ON s.id = ds.season_id AND s.is_current
      WHERE ds.farmer_id = f.id AND NOT f.deleted AND f.approval_level = 'Pending Kebele Review'
        AND ds.status IN ('KEBELE_APPROVED', 'REVISION_REQUESTED', 'REJECTED')`);
  }

  public async down(): Promise<void> {
    // the earlier (out-of-date) levels are not restored
  }
}
