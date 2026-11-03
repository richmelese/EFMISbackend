import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  Unique,
  UpdateDateColumn
} from 'typeorm';
import { NUMERIC } from '../../../common/utils/decimal';
import { Farmer } from '../../farmers/entities/farmer.entity';
import { Season } from '../../seasons/entities/season.entity';
import { AdminUnit } from '../../admin-units/entities/admin-unit.entity';
import { User } from '../../users/entities/user.entity';
import { DemandLine } from './demand-line.entity';

export const DEMAND_SUBMISSION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'KEBELE_APPROVED',
  'REVISION_REQUESTED',
  /** Some lines approved, the others returned to the DA for revision (REQ-1.1-006 partial approval) */
  'PARTIALLY_APPROVED',
  'REJECTED'
] as const;

export type DemandSubmissionStatus = (typeof DEMAND_SUBMISSION_STATUSES)[number];

export interface QualityFlag {
  code: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  reason?: string;
}

/**
 * Seasonal Demand Submission (REQ-1.1-001, REQ-1.1-006, REQ-1.2-001):
 * Represents a seasonal demand claim for a farmer in an agricultural season (e.g., Meher 2026).
 */
/** One request per farmer per season, so the id carries both: SUB-<season id>-<farmer number>. */
export const submissionId = (seasonId: string, farmerId: string) => `SUB-${seasonId}-${farmerId.replace(/^FARM-\d{4}-/, '')}`;

@Entity('demand_submissions')
@Unique('uq_demand_submissions_farmer_season', ['farmerId', 'seasonId'])
@Index('idx_demand_submissions_admin_unit_season_status', ['adminUnitId', 'seasonId', 'status'])
export class DemandSubmission {
  /** SUB-<season id>-<farmer number> (older rows: SUB-YYYY-XXXXX) */
  @PrimaryColumn({ type: 'varchar', length: 60 })
  id: string;

  @Index('idx_demand_submissions_farmer_id')
  @Column({ name: 'farmer_id', type: 'varchar', length: 40 })
  farmerId: string;

  @ManyToOne(() => Farmer, f => f.demandSubmissions, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'farmer_id' })
  farmer?: Farmer;

  @Index('idx_demand_submissions_season_id')
  @Column({ name: 'season_id', type: 'varchar', length: 40 })
  seasonId: string;

  @ManyToOne(() => Season)
  @JoinColumn({ name: 'season_id' })
  season?: Season;

  @Index('idx_demand_submissions_admin_unit_id')
  @Column({ name: 'admin_unit_id', type: 'varchar', length: 40 })
  adminUnitId: string;

  @ManyToOne(() => AdminUnit)
  @JoinColumn({ name: 'admin_unit_id' })
  adminUnit?: AdminUnit;

  /** DRAFT | SUBMITTED | KEBELE_APPROVED | REVISION_REQUESTED | REJECTED */
  @Column({ type: 'varchar', length: 30, default: 'DRAFT' })
  status: DemandSubmissionStatus;

  @Column({ name: 'quality_flags', type: 'jsonb', default: () => "'[]'" })
  qualityFlags: QualityFlag[];

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column(NUMERIC(10, 2, { default: 0, name: 'total_requested_qtl' }))
  totalRequestedQtl: number;

  @Column(NUMERIC(10, 2, { default: 0, name: 'total_recommended_qtl' }))
  totalRecommendedQtl: number;

  @Column(NUMERIC(10, 2, { default: 0, nullable: true, name: 'total_approved_qtl' }))
  totalApprovedQtl: number | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({ name: 'submitted_by', type: 'varchar', length: 40, nullable: true })
  submittedBy: string | null;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'submitted_by' })
  submitter?: User;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(() => DemandLine, line => line.submission, { cascade: true })
  lines: DemandLine[];
}

