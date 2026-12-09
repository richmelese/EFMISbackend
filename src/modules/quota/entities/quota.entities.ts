import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('quota_runs')
export class QuotaRun {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 40 }) season: string;
  @Column({ type: 'varchar', length: 30 }) algorithmVersion: string;
  @Column({ type: 'jsonb' }) weights: { historical: number; soilIndex: number; arrearsPenalty: number };
  @Column({ type: 'double precision' }) nationalTotalMt: number;
  @Column({ type: 'jsonb' }) results: any;
  @Column({ type: 'varchar', length: 12 }) status: string;
  @Column({ type: 'varchar', length: 160, nullable: true }) label: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('quota_adjustment_requests')
@Index(['regionId'])
export class QuotaAdjustmentRequest {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 40 }) regionId: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) season: string | null;
  @Column({ type: 'varchar', length: 10 }) direction: 'INCREASE' | 'DECREASE';
  @Column({ type: 'double precision' }) amountMt: number;
  @Column({ type: 'varchar', length: 40 }) justificationType: string;
  @Column({ type: 'text' }) justification: string;
  @Column({ type: 'jsonb', default: () => `'[]'` }) evidence: Array<{ name: string; url?: string; documentId?: string }>;
  @Column({ type: 'varchar', length: 20, default: 'SUBMITTED' }) status: string;
  @Column({ type: 'double precision', nullable: true }) decisionMt: number | null;
  @Column({ type: 'text', nullable: true }) decisionComments: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) decidedBy: string | null;
  @Column({ type: 'text', nullable: true }) appealReason: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('quota_allocations')
@Index(['regionId'])
@Index(['parentId'])
export class QuotaAllocation {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 10 }) level: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) parentId: string | null;
  @Column({ type: 'varchar', length: 40 }) regionId: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) unitId: string | null;
  @Column({ type: 'varchar', length: 200 }) recipientName: string;
  @Column({ type: 'varchar', length: 200, nullable: true }) recipientNameAm: string | null;
  @Column({ type: 'varchar', length: 40 }) season: string;
  @Column({ type: 'double precision', default: 0 }) npsbMt: number;
  @Column({ type: 'double precision', default: 0 }) ureaMt: number;
  @Column({ type: 'double precision', default: 0 }) otherMt: number;
  @Column({ type: 'varchar', length: 200, nullable: true }) allocationSource: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) deliveryWindow: string | null;
  @Column({ type: 'varchar', length: 30 }) status: string;
  @Column({ type: 'double precision', default: 0 }) receivedMt: number;
  @Column({ type: 'varchar', length: 20, default: 'Pending' }) reconciliationStatus: string;
  @Column({ type: 'text', nullable: true }) notes: string | null;
  @Column({ type: 'varchar', length: 10, default: 'PENDING' }) approvalStatus: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) signatureId: string | null;
  @Column({ type: 'timestamptz', nullable: true }) acknowledgedAt: Date | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) acknowledgedBy: string | null;
  @Column({ type: 'int', default: 1 }) version: number;
  @Column({ type: 'timestamptz', nullable: true }) deadlineAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) remindedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) escalatedAt: Date | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) logisticsRef: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Column({ type: 'int', default: 0 }) sort: number;
  /** PC only: what is left after every farmer got their share */
  @Column({ type: 'double precision', default: 0 }) carryOverNpsbMt: number;
  @Column({ type: 'double precision', default: 0 }) carryOverUreaMt: number;
  @Column({ type: 'double precision', default: 0 }) carryOverOtherMt: number;
  @Column({ type: 'timestamptz', nullable: true }) farmersAllocatedAt: Date | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) farmersAllocatedBy: string | null;
}

/** One farmer's share of a PC allocation (quintals) */
@Entity('farmer_allocations')
@Index(['allocationId', 'farmerId'], { unique: true })
export class FarmerAllocation {
  @PrimaryColumn({ type: 'varchar', length: 80 }) id: string;
  @Column({ type: 'varchar', length: 40 }) allocationId: string;
  @Column({ type: 'varchar', length: 40 }) farmerId: string;
  @Column({ type: 'varchar', length: 40 }) season: string;
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) approvedNpsbQtl: number;
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) approvedUreaQtl: number;
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) approvedOtherQtl: number;
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) npsbQtl: number;
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) ureaQtl: number;
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) otherQtl: number;
  @Column({ type: 'boolean', default: false }) adjusted: boolean;
  @Column({ type: 'text', nullable: true }) reason: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @Column({ type: 'timestamptz', nullable: true }) handedOverAt: Date | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) handedOverBy: string | null;
  @Column({ type: 'varchar', length: 24, nullable: true }) paymentMethod: string | null;
  @Column({ type: 'varchar', length: 24, default: 'UNPAID' }) paymentStatus: string;
  @Column({ type: 'varchar', length: 80, nullable: true }) paymentReference: string | null;
  @Column({ type: 'numeric', precision: 12, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) amountEtb: number;
  @Column({ type: 'numeric', precision: 12, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) arrearsSettledEtb: number;
  @Column({ type: 'timestamptz', nullable: true }) paidAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('quota_amendments')
@Index(['allocationId'])
export class QuotaAmendment {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 40 }) allocationId: string;
  @Column({ type: 'varchar', length: 40 }) amendmentType: string;
  @Column({ type: 'jsonb' }) beforeState: any;
  @Column({ type: 'jsonb' }) proposedState: any;
  @Column({ type: 'text' }) justification: string;
  @Column({ type: 'jsonb', default: () => `'[]'` }) evidence: any[];
  @Column({ type: 'jsonb', nullable: true }) impact: any;
  @Column({ type: 'varchar', length: 20, default: 'PENDING_APPROVAL' }) status: string;
  @Column({ type: 'varchar', length: 160, nullable: true }) requestedBy: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) decidedBy: string | null;
  @Column({ type: 'text', nullable: true }) decisionComments: string | null;
  @Column({ type: 'varchar', length: 40, nullable: true }) signatureId: string | null;
  @Column({ type: 'int', nullable: true }) targetVersion: number | null;
  @Column({ type: 'timestamptz', nullable: true }) rolledBackAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) decidedAt: Date | null;
}

@Entity('quota_letters')
export class QuotaLetter {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 40, unique: true }) controlNo: string;
  @Column({ type: 'varchar', length: 40 }) regionId: string;
  @Column({ type: 'varchar', length: 40 }) season: string;
  @Column({ type: 'jsonb' }) content: any;
  @Column({ type: 'varchar', length: 14, default: 'SENT' }) status: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) signatureId: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) readAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) acknowledgedAt: Date | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) acknowledgedBy: string | null;
}

@Entity('purchase_orders')
export class PurchaseOrder {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 40, unique: true }) controlNo: string;
  @Column({ type: 'varchar', length: 40 }) season: string;
  @Column({ type: 'jsonb' }) payload: any;
  @Column({ type: 'varchar', length: 30 }) status: string;
  @Column({ type: 'varchar', length: 12, default: 'STANDARD' }) priority: string;
  @Column({ type: 'jsonb', default: () => `'[]'` }) history: Array<{ status: string; at: string; by: string; note?: string | null }>;
  @Column({ type: 'varchar', length: 40, nullable: true }) signatureId: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

export interface MeetingPoll {
  id: string;
  question: string;
  options: Array<{ id: string; text: string }>;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
  multiple?: boolean;
  /** userId -> chosen option ids */
  votes: Record<string, string[]>;
  createdBy: string;
  createdAt: string;
}

@Entity('quota_meetings')
export class QuotaMeeting {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Column({ type: 'varchar', length: 40 }) season: string;
  @Column({ type: 'varchar', length: 200 }) title: string;
  @Column({ type: 'text' }) agenda: string;
  @Column({ type: 'varchar', length: 20, default: 'SCHEDULED' }) status: string;
  @Column({ type: 'timestamptz', nullable: true }) scheduledAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) concludedAt: Date | null;
  @Column({ type: 'varchar', length: 12, default: 'ALL' }) scope: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) targetRegionId: string | null;
  /** People/groups invited to this meeting (chosen when scheduling). */
  @Column({ type: 'jsonb', default: () => `'[]'` }) polls: MeetingPoll[];
  @Column({ type: 'jsonb', default: () => `'[]'` }) invitees: Array<Record<string, unknown>>;
  @Column({ type: 'jsonb', default: () => `'[]'` }) attendees: Array<{ userId?: string; name: string; role: string; regionId?: string; joinedAt?: string }>;
  @Column({ type: 'jsonb', default: () => `'[]'` }) agreedAdjustments: Array<{ requestId?: string; regionId: string; agreedMT: number; note: string }>;
  @Column({ type: 'text', nullable: true }) minutes: string | null;
  @Column({ type: 'text', nullable: true }) meetingUrl: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) createdBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}
