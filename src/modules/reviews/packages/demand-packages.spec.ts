import { DemandSubmission } from '../../demand/entities/demand-submission.entity';
import { validateDefinition } from '../../workflow/workflow.types';
import { DEMAND_PACKAGE_REVIEW_WORKFLOW } from './demand-package-review.workflow';
import { snapshotOf, sumLines } from './demand-packages.service';
import { packageId } from './entities/demand-package.entity';

const submission = (id: string, lines: Array<{ type: string; qtl: number | null; status?: 'APPROVED' | 'REVISION_REQUESTED' | null }>) =>
  ({
    id,
    farmerId: `FARM-${id}`,
    farmer: { name: `Farmer ${id}` },
    lines: lines.map(l => ({ fertilizerType: l.type, approvedQtl: l.qtl, status: l.status ?? 'APPROVED' }))
  }) as unknown as DemandSubmission;

describe('demand packages', () => {
  it('a member snapshot holds the approved quintals per fertilizer type', () => {
    expect(snapshotOf(submission('S1', [{ type: 'NPS_B', qtl: 7.5 }, { type: 'UREA', qtl: 9 }]))).toEqual({
      submissionId: 'S1', farmerId: 'FARM-S1', farmerName: 'Farmer S1', approvedQtl: 16.5, lines: { NPS_B: 7.5, UREA: 9 }
    });
  });

  it('a line still returned for revision, or without an approved quantity, adds nothing', () => {
    const s = snapshotOf(submission('S2', [{ type: 'NPS_B', qtl: 2 }, { type: 'UREA', qtl: 3, status: 'REVISION_REQUESTED' }, { type: 'DAP', qtl: null }]));
    expect(s.lines).toEqual({ NPS_B: 2, DAP: 0 });
    expect(s.approvedQtl).toBe(2);
  });

  it('package lines are the members summed per fertilizer type, without floating-point noise', () => {
    expect(sumLines([{ lines: { UREA: 0.1, NPS_B: 1 } }, { lines: { UREA: 0.2 } }])).toEqual([
      { fertilizerType: 'NPS_B', approvedQtl: 1, adjustedQtl: null, finalQtl: 1 },
      { fertilizerType: 'UREA', approvedQtl: 0.3, adjustedQtl: null, finalQtl: 0.3 }
    ]);
    expect(sumLines([])).toEqual([]);
  });

  it('a package id names the season, unit and revision', () => {
    expect(packageId('MEHER-2026', 'KEB-01', 2)).toBe('PKG-MEHER-2026-KEB-01-R2');
  });

  it('the review workflow definition is valid', () => {
    expect(() => validateDefinition(DEMAND_PACKAGE_REVIEW_WORKFLOW)).not.toThrow();
  });
});
