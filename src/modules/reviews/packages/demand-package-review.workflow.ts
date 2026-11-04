import { WorkflowDefinition } from "../../workflow/workflow.types";

/**
 * Area review of a submitted demand package (REQ-1.2-003, REQ-1.2-004). One case per package revision, on the package
 * (RECORD shape: a unit submits several revisions in a season, which the one-case-per-unit-and-season UNIT_SEASON shape
 * cannot hold), opened at the unit above it. One definition per review level, because a transition carries one
 * permission: the woreda reviews kebele packages, the zone reviews woreda packages, the region zone packages (Phase 6).
 * The package status follows the case status (DemandPackagesService). Decisions are taken through AreaReviewService,
 * which also forwards the reviewer's own package once every member is approved, and notifies (the engine does not:
 * notifyChannels is empty).
 */

/**
 * Woreda review of kebele packages. APPROVED stays open: the zone can send a woreda package back for re-review.
 * Reminders: daily once a package has waited 3 days (REQ-1.2-003).
 */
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
    // the zone returned the woreda package: its kebele packages are reviewed again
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

/** Zone review of woreda packages. Reminders: daily once a package has waited 5 days (REQ-1.2-004). */
export const ZONE_PACKAGE_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: "ZONE_PACKAGE_REVIEW",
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
  ],
  deadlineHours: { SUBMITTED: 120 },
};

/** Region review of zone packages: the actions come with Phase 6 (regional analysis and submission to MoA). */
export const REGION_PACKAGE_REVIEW_WORKFLOW: WorkflowDefinition = {
  name: "REGION_PACKAGE_REVIEW",
  shape: "RECORD",
  entityType: "DEMAND_PACKAGE",
  initialStatus: "SUBMITTED",
  terminal: [],
  transitions: [],
  notifyChannels: [],
};

export const PACKAGE_REVIEW_WORKFLOWS = [
  DEMAND_PACKAGE_REVIEW_WORKFLOW,
  ZONE_PACKAGE_REVIEW_WORKFLOW,
  REGION_PACKAGE_REVIEW_WORKFLOW,
];

export type ReviewLevel = "WOREDA" | "ZONE" | "REGION";

/** The review level of the unit a package is submitted to (special woredas review like woredas, city administrations like zones). */
export const REVIEW_LEVEL: Record<string, ReviewLevel> = {
  WOREDA: "WOREDA",
  SPECIAL_WOREDA: "WOREDA",
  ZONE: "ZONE",
  CITY_ADMIN: "ZONE",
  REGION: "REGION",
};

/** Per review level: the workflow of the packages it receives, its permission and its own package type (none for the region yet). */
export const LEVEL_CONFIG: Record<
  ReviewLevel,
  {
    workflow: WorkflowDefinition;
    permission: "woreda:review" | "zone:review" | null;
    packageType: "WOREDA" | "ZONE" | null;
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
    permission: null,
    packageType: null,
    role: "REGION",
  },
};
