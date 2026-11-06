import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { NUMERIC } from "../../../../common/utils/decimal";
import { AdminUnit } from "../../../admin-units/entities/admin-unit.entity";
import { Season } from "../../../seasons/entities/season.entity";

export const PACKAGE_UNIT_TYPES = [
  "KEBELE",
  "WOREDA",
  "ZONE",
  "REGION",
] as const;
export type PackageUnitType = (typeof PACKAGE_UNIT_TYPES)[number];

/**
 * OPEN collects members; SUBMITTED onwards is the area review (Stage B). A returned member comes back as a new
 * revision; DISPUTED is zone only.
 */
export const PACKAGE_STATUSES = [
  "OPEN",
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
  "RETURNED",
  "PARTIALLY_APPROVED",
  "HELD",
  "DISPUTED",
] as const;
export type PackageStatus = (typeof PACKAGE_STATUSES)[number];

/** One package per id: PKG-<season id>-<unit id>-R<revision>. */
export const packageId = (seasonId: string, unitId: string, revision: number) =>
  `PKG-${seasonId}-${unitId}-R${revision}`;

/**
 * A unit's approved demand for a season, sent up for area review as one package (REQ-1.2-001, REQ-1.2-003).
 * Revisions: approvals after a package was submitted are collected by the next revision (decision P2).
 */
@Entity("demand_packages")
@Index(
  "uq_demand_packages_unit_season_revision",
  ["adminUnitId", "seasonId", "revision"],
  { unique: true },
)
@Index("uq_demand_packages_open", ["adminUnitId", "seasonId"], {
  unique: true,
  where: `status = 'OPEN'`,
})
@Index("uq_demand_packages_active_review", ["adminUnitId", "seasonId"], {
  unique: true,
  where: `unit_type <> 'KEBELE' AND status IN ('OPEN', 'HELD', 'DISPUTED')`,
})
@Index("idx_demand_packages_parent", ["parentPackageId"])
export class DemandPackage {
  @PrimaryColumn({ type: "varchar", length: 60 })
  id: string;

  @Column({ name: "unit_type", type: "varchar", length: 20 })
  unitType: PackageUnitType;

  @Column({ name: "admin_unit_id", type: "varchar", length: 40 })
  adminUnitId: string;

  @ManyToOne(() => AdminUnit)
  @JoinColumn({ name: "admin_unit_id" })
  adminUnit?: AdminUnit;

  @Column({ name: "season_id", type: "varchar", length: 40 })
  seasonId: string;

  @ManyToOne(() => Season)
  @JoinColumn({ name: "season_id" })
  season?: Season;

  @Column({ type: "int" })
  revision: number;

  @Column({ type: "varchar", length: 30, default: "OPEN" })
  status: PackageStatus;

  /** The woreda / zone package this one was forwarded in (Stage B) */
  @Column({
    name: "parent_package_id",
    type: "varchar",
    length: 60,
    nullable: true,
  })
  parentPackageId: string | null;

  /** DEMAND_PACKAGE_REVIEW case, opened at submission */
  @Column({
    name: "workflow_case_id",
    type: "varchar",
    length: 40,
    nullable: true,
  })
  workflowCaseId: string | null;

  @Column({ name: "member_count", type: "int", default: 0 })
  memberCount: number;

  @Column(NUMERIC(14, 2, { name: "total_approved_qtl", default: 0 }))
  totalApprovedQtl: number;

  @Column({ name: "submitted_at", type: "timestamptz", nullable: true })
  submittedAt: Date | null;

  /** User id, or null when submitted automatically at the collection deadline */
  @Column({ name: "submitted_by", type: "varchar", length: 40, nullable: true })
  submittedBy: string | null;

  @Column({ name: "auto_submitted", type: "boolean", default: false })
  autoSubmitted: boolean;

  @Column({ name: "signature_id", type: "varchar", length: 40, nullable: true })
  signatureId: string | null;

  /** When / by whom the reviewer one level up approved or returned this package */
  @Column({ name: "decided_at", type: "timestamptz", nullable: true })
  decidedAt: Date | null;

  @Column({ name: "decided_by", type: "varchar", length: 40, nullable: true })
  decidedBy: string | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;

  @OneToMany(() => DemandPackageMember, (m) => m.package)
  members?: DemandPackageMember[];

  @OneToMany(() => DemandPackageLine, (l) => l.package)
  lines?: DemandPackageLine[];
}

/**
 * What a submitted package contains: for a kebele package the farmers' requests (snapshot of the approved quintals per
 * fertilizer type at submission), for a woreda / zone package the child packages. A request belongs to one kebele
 * package only.
 */
@Entity("demand_package_members")
@Index("idx_demand_package_members_package", ["packageId"])
@Index("uq_demand_package_members_submission", ["submissionId"], {
  unique: true,
  where: "submission_id IS NOT NULL AND released_at IS NULL",
})
@Index("uq_demand_package_members_child", ["childPackageId"], {
  unique: true,
  where: "child_package_id IS NOT NULL AND released_at IS NULL",
})
export class DemandPackageMember {
  @PrimaryGeneratedColumn("increment", { type: "bigint" })
  id: string;

  @Column({ name: "package_id", type: "varchar", length: 60 })
  packageId: string;

  @ManyToOne(() => DemandPackage, (p) => p.members, { onDelete: "CASCADE" })
  @JoinColumn({ name: "package_id" })
  package?: DemandPackage;

  @Column({
    name: "submission_id",
    type: "varchar",
    length: 60,
    nullable: true,
  })
  submissionId: string | null;

  @Column({
    name: "child_package_id",
    type: "varchar",
    length: 60,
    nullable: true,
  })
  childPackageId: string | null;

  @Column({ name: "farmer_id", type: "varchar", length: 40, nullable: true })
  farmerId: string | null;

  @Column(NUMERIC(14, 2, { name: "approved_qtl", default: 0 }))
  approvedQtl: number;

  /** Approved quintals per fertilizer type at submission, e.g. { "UREA": 4.5, "NPS_B": 3.75 } */
  @Column({ type: "jsonb", default: () => "'{}'" })
  lines: Record<string, number>;

  /** Set when the package was returned: the member is free to join the next revision */
  @Column({ name: "released_at", type: "timestamptz", nullable: true })
  releasedAt: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}

/** Package totals per fertilizer type: approved = sum of members; adjusted / final are set by the area review (Stage B). */
@Entity("demand_package_lines")
export class DemandPackageLine {
  @PrimaryColumn({ name: "package_id", type: "varchar", length: 60 })
  packageId: string;

  @ManyToOne(() => DemandPackage, (p) => p.lines, { onDelete: "CASCADE" })
  @JoinColumn({ name: "package_id" })
  package?: DemandPackage;

  @PrimaryColumn({ name: "fertilizer_type", type: "varchar", length: 40 })
  fertilizerType: string;

  @Column(NUMERIC(14, 2, { name: "approved_qtl", default: 0 }))
  approvedQtl: number;

  @Column(NUMERIC(14, 2, { name: "adjusted_qtl", nullable: true }))
  adjustedQtl: number | null;

  @Column(NUMERIC(14, 2, { name: "final_qtl", default: 0 }))
  finalQtl: number;
}

/**
 * A reviewer's change to a member package's quantity of one fertilizer type (REQ-1.2-003 / -004). `packageId` is the
 * woreda / zone package under review, `memberPackageId` the kebele / woreda package whose line changed.
 */
@Entity("demand_package_adjustments")
@Index("idx_demand_package_adjustments_package", ["packageId"])
@Index("idx_demand_package_adjustments_member", ["memberPackageId"])
export class DemandPackageAdjustment {
  @PrimaryGeneratedColumn("increment", { type: "bigint" })
  id: string;

  @Column({ name: "package_id", type: "varchar", length: 60 })
  packageId: string;

  @Column({ name: "member_package_id", type: "varchar", length: 60 })
  memberPackageId: string;

  @Column({ name: "fertilizer_type", type: "varchar", length: 40 })
  fertilizerType: string;

  @Column(NUMERIC(14, 2, { name: "from_qtl" }))
  fromQtl: number;

  @Column(NUMERIC(14, 2, { name: "to_qtl" }))
  toQtl: number;

  /** null when the line was 0 before */
  @Column(NUMERIC(9, 2, { name: "change_pct", nullable: true }))
  changePct: number | null;

  @Column({ type: "text" })
  justification: string;

  /** Review level that made the change: WOREDA or ZONE */
  @Column({ type: "varchar", length: 20 })
  level: string;

  /** Version of the member package after this change */
  @Column({ type: "int" })
  version: number;

  @Column({ name: "author_id", type: "varchar", length: 40, nullable: true })
  authorId: string | null;

  @Column({ name: "author_name", type: "varchar", length: 160 })
  authorName: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}

/** A package's lines (final quintals per fertilizer type) before and after one change. */
@Entity("demand_package_versions")
@Index("uq_demand_package_versions_package_version", ["packageId", "version"], {
  unique: true,
})
export class DemandPackageVersion {
  @PrimaryGeneratedColumn("increment", { type: "bigint" })
  id: string;

  @Column({ name: "package_id", type: "varchar", length: 60 })
  packageId: string;

  @Column({ type: "int" })
  version: number;

  /** ADJUSTMENT (more reasons may follow) */
  @Column({ type: "varchar", length: 30 })
  reason: string;

  @Column({ name: "adjustment_id", type: "bigint", nullable: true })
  adjustmentId: string | null;

  @Column({ name: "lines_before", type: "jsonb" })
  linesBefore: Record<string, number>;

  @Column({ name: "lines_after", type: "jsonb" })
  linesAfter: Record<string, number>;

  @Column({ name: "created_by", type: "varchar", length: 40, nullable: true })
  createdBy: string | null;

  @Column({ name: "created_by_name", type: "varchar", length: 160 })
  createdByName: string;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;
}
