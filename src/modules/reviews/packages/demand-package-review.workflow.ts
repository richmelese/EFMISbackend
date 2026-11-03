import { WorkflowDefinition } from '../../workflow/workflow.types';

/**
 * Area review of a submitted demand package (REQ-1.2-003, REQ-1.2-004). One case per package revision (RECORD shape:
 * a unit can submit several revisions in a season, which the one-case-per-unit-and-season UNIT_SEASON shape cannot
 * hold). The case is opened at the unit above the package (kebele package → woreda). The review actions — approve,
 * adjust, return, partial approval, hold, dispute — are added in Stage B.
 */
export const DEMAND_PACKAGE_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: 'DEMAND_PACKAGE_REVIEW',
  shape: 'RECORD',
  entityType: 'DEMAND_PACKAGE',
  initialStatus: 'SUBMITTED',
  terminal: [],
  transitions: []
};
