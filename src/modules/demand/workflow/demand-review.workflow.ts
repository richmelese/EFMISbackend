import { WorkflowDefinition } from '../../workflow/workflow.types';

export const FARMER_DEMAND_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: 'FARMER_DEMAND_REVIEW',
  shape: 'RECORD',
  entityType: 'DEMAND_SUBMISSION',
  initialStatus: 'PENDING_KEBELE_REVIEW',
  terminal: ['KEBELE_APPROVED', 'REJECTED'],
  transitions: [
    {
      action: 'APPROVE',
      from: ['PENDING_KEBELE_REVIEW'],
      to: 'KEBELE_APPROVED',
      permission: 'kebele:review',
      signature: true
    },
    {
      action: 'REQUEST_REVISION',
      from: ['PENDING_KEBELE_REVIEW'],
      to: 'REVISION_REQUESTED',
      permission: 'kebele:review',
      commentsRequired: true
    },
    {
      action: 'PARTIAL_APPROVE',
      from: ['PENDING_KEBELE_REVIEW'],
      to: 'PARTIALLY_APPROVED',
      permission: 'kebele:review',
      signature: true,
      commentsRequired: true
    },
    {
      action: 'REVISE',
      from: ['REVISION_REQUESTED', 'PARTIALLY_APPROVED'],
      to: 'PENDING_KEBELE_REVIEW',
      permission: 'farmers:update'
    },
    {
      action: 'REOPEN',
      from: ['KEBELE_APPROVED'],
      to: 'PENDING_KEBELE_REVIEW',
      permission: 'kebele:review',
      commentsRequired: true,
      reopens: true
    },
    {
      action: 'REJECT',
      from: ['PENDING_KEBELE_REVIEW', 'REVISION_REQUESTED'],
      to: 'REJECTED',
      permission: 'kebele:review',
      commentsRequired: true
    }
  ],
  deadlineHours: { PENDING_KEBELE_REVIEW: 168 }
};
