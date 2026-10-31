import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type VerificationKind = 'FAYDA' | 'NRLAIS' | 'ATI';

/**
 * Every check of a farmer against a national registry (REQ-1.1-003 Verification Logging): Fayda, NRLAIS, ATI. Checks
 * made before the farmer exists (look-ups during registration) get the farmer id once the farmer is registered.
 * result: VERIFIED | INVALID | NOT_FOUND | MISMATCH | PARTIAL | UNAVAILABLE | NO_MATCH | MATCH | REGISTERED_ELSEWHERE
 */
@Entity('farmer_verifications')
@Index('IDX_farmer_verifications_subject', ['kind', 'subject'])
export class FarmerVerification {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: string;
  @Index('IDX_farmer_verifications_farmer_id')
  @Column({ type: 'varchar', length: 20, nullable: true })
  farmerId: string | null;
  @Column({ type: 'varchar', length: 10 }) kind: VerificationKind;
  /** The Fayda ID, land certificate number or ATI query that was checked */
  @Column({ type: 'varchar', length: 80 }) subject: string;
  @Column({ type: 'varchar', length: 30 }) result: string;
  @Column({ type: 'text', nullable: true }) reason: string | null;
  /** SIMULATED | API | LEGACY */
  @Column({ type: 'varchar', length: 20 }) source: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) userId: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}
