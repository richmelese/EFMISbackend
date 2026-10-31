import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type ChangeSource = 'FAYDA' | 'ATI';
export type ChangeStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'SUPERSEDED';

/**
 * A farmer's detail that Fayda or the ATI registry holds differently (REQ-1.1-004 "Notification of changes for review
 * and verification"). The kebele officer accepts (the record changes, audited) or rejects it; a newer difference for
 * the same field supersedes a pending one.
 */
@Entity('farmer_change_proposals')
@Index('uq_farmer_change_proposals_pending', ['farmerId', 'field', 'source'], { unique: true, where: "status = 'PENDING'" })
export class FarmerChangeProposal {
  @PrimaryGeneratedColumn() id: number;
  @Index('IDX_farmer_change_proposals_farmer_id') @Column({ type: 'varchar', length: 20 }) farmerId: string;
  @Column({ type: 'varchar', length: 10 }) source: ChangeSource;
  /** firstName | middleName | lastName | gender | nationalIdNumber | phone */
  @Column({ type: 'varchar', length: 30 }) field: string;
  @Column({ type: 'varchar', length: 240, nullable: true }) currentValue: string | null;
  @Column({ type: 'varchar', length: 240 }) proposedValue: string;
  @Column({ type: 'varchar', length: 20, default: 'PENDING' }) status: ChangeStatus;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Column({ type: 'varchar', length: 40, nullable: true }) decidedBy: string | null;
  @Column({ type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @Column({ type: 'text', nullable: true }) decisionComment: string | null;
}
