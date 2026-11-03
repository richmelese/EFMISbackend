import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Farmers deleted before their requests were removed with them: their open requests (draft, submitted, revision
 * requested) are deleted with their lines, the review cases of those requests cancelled, and their current-season
 * demand lines cleared — what deleting a farmer does from now on (FarmersService.softDelete).
 */
export class DeletedFarmersOpenRequests1793300001400 implements MigrationInterface {
  name = 'DeletedFarmersOpenRequests1793300001400';

  public async up(q: QueryRunner): Promise<void> {
    const open = `SELECT ds.id FROM demand_submissions ds JOIN farmers f ON f.id = ds.farmer_id
                  WHERE f.deleted AND ds.status IN ('DRAFT', 'SUBMITTED', 'REVISION_REQUESTED')`;
    await q.query(`
      INSERT INTO workflow_actions (case_id, action, from_status, to_status, level, actor_id, actor_name, comments)
      SELECT c.id, 'CANCEL', c.status, 'CANCELLED', c.level, NULL, 'System', 'Farmer deleted'
      FROM workflow_cases c WHERE c.entity_type = 'DEMAND_SUBMISSION' AND c.closed_at IS NULL AND c.entity_id IN (${open})`);
    await q.query(`
      UPDATE workflow_cases SET status = 'CANCELLED', due_at = NULL, closed_at = now(), version = version + 1
      WHERE entity_type = 'DEMAND_SUBMISSION' AND closed_at IS NULL AND entity_id IN (${open})`);
    await q.query(`DELETE FROM demand_lines WHERE submission_id IN (${open})`);
    await q.query(`DELETE FROM demand_submissions WHERE id IN (${open})`);
    await q.query(`DELETE FROM farmer_demands WHERE farmer_id IN (SELECT id FROM farmers WHERE deleted)`);
  }

  public async down(): Promise<void> {
    // the deleted requests are not restored
  }
}
