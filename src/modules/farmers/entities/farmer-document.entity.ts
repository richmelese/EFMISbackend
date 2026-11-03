import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

export type DocumentStatus = 'ACTIVE' | 'REPLACED' | 'WITHDRAWN' | 'DELETED';

/**
 * Photo / ID / land certificate of a farmer (REQ-1.1-002 / -005). `sha256` is over the file's bytes (the same file may
 * be stored more than once). A newer upload of a single type replaces the earlier one; a removed document, or every
 * document when the farmer withdraws consent, is withdrawn and deleted when its write-once retention ends.
 */
@Entity('farmer_documents')
export class FarmerDocument {
  @PrimaryColumn({ type: 'varchar', length: 40 }) id: string;
  @Index() @Column({ type: 'varchar', length: 20 }) farmerId: string;
  /** The farm a land certificate belongs to */
  @Column({ type: 'varchar', length: 20, nullable: true }) farmId: string | null;
  @Column({ type: 'varchar', length: 30 }) docType: string;
  @Column({ type: 'varchar', length: 240 }) fileName: string;
  @Column({ type: 'varchar', length: 60 }) mimeType: string;
  @Column({ type: 'int' }) sizeBytes: number;
  @Index('IDX_farmer_documents_sha256') @Column({ type: 'varchar', length: 64 }) sha256: string;
  /** Object key in the MinIO bucket efmis-farmer-documents: <farmerId>/<documentId>.<ext> */
  @Column({ type: 'text' }) storageKey: string;
  /** The stored object version (buckets are versioned): deletion after retention removes exactly this version */
  @Column({ type: 'varchar', length: 200, nullable: true }) versionId: string | null;
  @Column({ type: 'timestamptz', nullable: true }) retainUntil: Date | null;
  @Column({ type: 'boolean', default: false }) consentGiven: boolean;
  @Column({ type: 'timestamptz', nullable: true }) consentAt: Date | null;
  /** User who recorded the farmer's consent */
  @Column({ type: 'varchar', length: 40, nullable: true }) consentBy: string | null;
  @Column({ type: 'varchar', length: 40, nullable: true }) consentTextVersion: string | null;
  @Column({ type: 'varchar', length: 20, default: 'ACTIVE' }) status: DocumentStatus;
  @Column({ type: 'varchar', length: 40, nullable: true }) replacedBy: string | null;
  @Column({ type: 'timestamptz', nullable: true }) statusChangedAt: Date | null;
  @Column({ type: 'varchar', length: 40, nullable: true }) uploadedBy: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}
