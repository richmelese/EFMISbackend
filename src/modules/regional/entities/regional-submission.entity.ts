import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

export const REGIONAL_SUBMISSION_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'SUBMITTED',
  'RECEIVED',
  'ACKNOWLEDGED',
  'RETURNED',
  'WITHDRAWN',
  'DELIVERY_FAILED'
] as const;

export type RegionalSubmissionStatus = (typeof REGIONAL_SUBMISSION_STATUSES)[number];

@Entity('regional_submissions')
@Index(['regionId', 'seasonId', 'version'], { unique: true })
export class RegionalSubmission {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  id: string;

  @Column({ type: 'varchar', length: 40 })
  regionId: string;

  @Column({ type: 'varchar', length: 40 })
  seasonId: string;

  @Column({ type: 'int' })
  version: number;

  @Column({ type: 'varchar', length: 20 })
  status: RegionalSubmissionStatus;

  @Column({ type: 'varchar', length: 60, unique: true })
  receiptNo: string;

  @Column({ type: 'jsonb' })
  payload: any;

  @Column({ type: 'varchar', length: 64, nullable: true })
  payloadHash: string | null;

  @Column({ type: 'int', default: 0 })
  payloadSizeBytes: number;

  @Column({ type: 'jsonb' })
  dataQuality: any;

  @Column({ type: 'text', nullable: true })
  finalComments: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  workflowCaseId: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  signatureId: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  submittedBy: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  outboxMessageId: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  receivedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  acknowledgedAt: Date | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  acknowledgedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  withdrawnAt: Date | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  withdrawnBy: string | null;

  @Column({ type: 'text', nullable: true })
  withdrawnReason: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  updatedAt: Date;
}
