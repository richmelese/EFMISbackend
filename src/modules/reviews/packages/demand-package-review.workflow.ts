import { WorkflowDefinition } from "../../workflow/workflow.types";


export const DEMAND_PACKAGE_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: "DEMAND_PACKAGE_REVIEW",
  shape: "RECORD",
  entityType: "DEMAND_PACKAGE",
  initialStatus: "SUBMITTED",
  terminal: ["RETURNED"],
  notifyChannels: [],
  transitions: [
    {
      action: "APPROVE",
      from: ["SUBMITTED"],
      to: "APPROVED",
      permission: "woreda:review",
      signature: true,
    },
    {
      action: "RETURN",
      from: ["SUBMITTED"],
      to: "RETURNED",
      permission: "woreda:review",
      commentsRequired: true,
    },
    {
      action: "HOLD",
      from: ["SUBMITTED"],
      to: "HELD",
      permission: "woreda:review",
      commentsRequired: true,
    },
    {
      action: "RESUME",
      from: ["HELD"],
      to: "SUBMITTED",
      permission: "woreda:review",
    },
    {
      action: "REOPEN",
      from: ["APPROVED"],
      to: "SUBMITTED",
      permission: "zone:review",
      commentsRequired: true,
    },
  ],
  deadlineHours: { SUBMITTED: 72 },
};

export const ZONE_PACKAGE_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: "ZONE_PACKAGE_REVIEW",
  shape: "RECORD",
  entityType: "DEMAND_PACKAGE",
  initialStatus: "SUBMITTED",
  terminal: ["RETURNED"],
  notifyChannels: [],
  transitions: [
    {
      action: "APPROVE",
      from: ["SUBMITTED"],
      to: "APPROVED",
      permission: "zone:review",
      signature: true,
    },
    {
      action: "RETURN",
      from: ["SUBMITTED"],
      to: "RETURNED",
      permission: "zone:review",
      commentsRequired: true,
    },
    {
      action: "DISPUTE",
      from: ["SUBMITTED"],
      to: "DISPUTED",
      permission: "zone:review",
      commentsRequired: true,
    },
    {
      action: "RESUME",
      from: ["DISPUTED"],
      to: "SUBMITTED",
      permission: "zone:review",
    },
    {
      action: "REOPEN",
      from: ["APPROVED"],
      to: "SUBMITTED",
      permission: "region:review",
      commentsRequired: true,
    },
  ],
  deadlineHours: { SUBMITTED: 120 },
};

export const REGION_PACKAGE_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: "REGION_PACKAGE_REVIEW",
  shape: "RECORD",
  entityType: "DEMAND_PACKAGE",
  initialStatus: "SUBMITTED",
  terminal: ["APPROVED", "RETURNED"],
  notifyChannels: [],
  transitions: [
    {
      action: "APPROVE",
      from: ["SUBMITTED"],
      to: "APPROVED",
      permission: "region:approve",
      signature: true,
    },
    {
      action: "RETURN",
      from: ["SUBMITTED"],
      to: "RETURNED",
      permission: "region:review",
      commentsRequired: true,
    },
  ],
  deadlineHours: { SUBMITTED: 120 },
};

export const PACKAGE_REVIEW_WORKFLOWS = [
  DEMAND_PACKAGE_REVIEW_WORKFLOW,
  ZONE_PACKAGE_REVIEW_WORKFLOW,
  REGION_PACKAGE_REVIEW_WORKFLOW,
];

export type ReviewLevel = "WOREDA" | "ZONE" | "REGION";

export const REVIEW_LEVEL: Record<string, ReviewLevel> = {
  WOREDA: "WOREDA",
  SPECIAL_WOREDA: "WOREDA",
  ZONE: "ZONE",
  CITY_ADMIN: "ZONE",
  REGION: "REGION",
};

export const LEVEL_CONFIG: Record<
  ReviewLevel,
  {
    workflow: WorkflowDefinition;
    permission: "woreda:review" | "zone:review" | "region:review";
    packageType: "WOREDA" | "ZONE" | "REGION";
    role: string;
  }
> = {
  WOREDA: {
    workflow: DEMAND_PACKAGE_REVIEW_WORKFLOW,
    permission: "woreda:review",
    packageType: "WOREDA",
    role: "WOREDA",
  },
  ZONE: {
    workflow: ZONE_PACKAGE_REVIEW_WORKFLOW,
    permission: "zone:review",
    packageType: "ZONE",
    role: "ZONE",
  },
  REGION: {
    workflow: REGION_PACKAGE_REVIEW_WORKFLOW,
    permission: "region:review",
    packageType: "REGION",
    role: "REGION",
  },
};
