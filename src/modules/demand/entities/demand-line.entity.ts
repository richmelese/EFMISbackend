import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn
} from 'typeorm';
import { NUMERIC } from '../../../common/utils/decimal';
import { DemandSubmission, QualityFlag } from './demand-submission.entity';

export const FERTILIZER_TYPES = ['UREA', 'DAP', 'NPS_B', 'NPK_ZN', 'NPSB', 'NPS'] as const;
export type FertilizerType = (typeof FERTILIZER_TYPES)[number];

export type DemandLineStatus = 'APPROVED' | 'REVISION_REQUESTED';

/**
 * Seasonal Demand Line (REQ-1.1-001, REQ-1.1-006):
 * Specific requested, recommended, and approved quantities for one fertilizer type.
 */
@Entity('demand_lines')
@Unique('uq_demand_lines_submission_type', ['submissionId', 'fertilizerType'])
@Index('idx_demand_lines_submission_id', ['submissionId'])
export class DemandLine {
  /** LINE-YYYY-XXXXX */
  @PrimaryColumn({ type: 'varchar', length: 60 })
  id: string;

  @Column({ name: 'submission_id', type: 'varchar', length: 60 })
  submissionId: string;

  @ManyToOne(() => DemandSubmission, s => s.lines, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'submission_id' })
  submission?: DemandSubmission;

  @Column({ name: 'fertilizer_type', type: 'varchar', length: 40 })
  fertilizerType: string;

  @Column(NUMERIC(10, 2, { name: 'requested_qtl' }))
  requestedQtl: number;

  @Column(NUMERIC(10, 2, { name: 'recommended_qtl' }))
  recommendedQtl: number;

  @Column(NUMERIC(10, 2, { nullable: true, name: 'approved_qtl' }))
  approvedQtl: number | null;

  /** Kebele decision on this line: APPROVED (locked) or REVISION_REQUESTED (the DA revises it); null until decided */
  @Column({ type: 'varchar', length: 30, nullable: true })
  status: DemandLineStatus | null;

  /** Why the kebele returned this line */
  @Column({ name: 'review_comment', type: 'text', nullable: true })
  reviewComment: string | null;

  @Column({ name: 'quality_flags', type: 'jsonb', default: () => "'[]'" })
  qualityFlags: QualityFlag[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

