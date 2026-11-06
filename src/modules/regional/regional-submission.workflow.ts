import { WorkflowDefinition } from '../workflow/workflow.types';

export const REGIONAL_SUBMISSION_WORKFLOW: WorkflowDefinition = {
  name: 'REGIONAL_SUBMISSION',
  shape: 'RECORD',
  entityType: 'REGIONAL_SUBMISSION',
  initialStatus: 'DRAFT',
  terminal: ['ACKNOWLEDGED', 'WITHDRAWN', 'DELIVERY_FAILED'],
  notifyChannels: [],
  transitions: [
    {
      action: 'SEND_FOR_APPROVAL',
      from: ['DRAFT', 'RETURNED'],
      to: 'PENDING_APPROVAL',
      permission: 'region:review'
    },
    {
      action: 'APPROVE',
      from: ['PENDING_APPROVAL'],
      to: 'SUBMITTED',
      permission: 'region:approve',
      signature: true
    },
    {
      action: 'RETURN',
      from: ['PENDING_APPROVAL'],
      to: 'RETURNED',
      permission: 'region:approve',
      commentsRequired: true
    },
    {
      action: 'WITHDRAW',
      from: ['DRAFT', 'PENDING_APPROVAL', 'SUBMITTED', 'RECEIVED'],
      to: 'WITHDRAWN',
      permission: 'region:approve',
      commentsRequired: true
    },
    {
      action: 'RECEIVE',
      from: ['SUBMITTED'],
      to: 'RECEIVED',
      permission: 'national:edit'
    },
    {
      action: 'ACKNOWLEDGE',
      from: ['SUBMITTED', 'RECEIVED'],
      to: 'ACKNOWLEDGED',
      permission: 'national:edit'
    },
    {
      action: 'FAIL_DELIVERY',
      from: ['SUBMITTED'],
      to: 'DELIVERY_FAILED',
      permission: 'region:approve'
    }
  ],
  deadlineHours: {
    PENDING_APPROVAL: 48,
    SUBMITTED: 24
  }
};
