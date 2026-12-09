import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

const numCol = {
  type: 'numeric' as const,
  precision: 12,
  scale: 2,
  default: 0,
  transformer: { to: (v: number) => v, from: (v: string) => Number(v) }
};

@Entity('farmer_payments')
@Index(['farmerId', 'createdAt'])
export class FarmerPayment {
  @PrimaryColumn({ type: 'varchar', length: 60 })
  id: string;

  @Column({ type: 'varchar', length: 40 })
  farmerId: string;

  @Column({ type: 'varchar', length: 40, nullable: true })
  allocationId: string | null;

  @Column({ type: 'varchar', length: 40 })
  season: string;

  /** HANDOVER | ARREARS_REPAYMENT */
  @Column({ type: 'varchar', length: 24 })
  kind: string;

  /** CASH | TELEBIRR | BANK_CREDIT | BANK_TRANSFER */
  @Column({ type: 'varchar', length: 24 })
  paymentMethod: string;

  /** PAID | CREDIT_AUTHORIZED */
  @Column({ type: 'varchar', length: 24 })
  paymentStatus: string;

  @Column({ type: 'varchar', length: 80 })
  paymentReference: string;

  @Column(numCol)
  fertilizerAmountEtb: number;

  @Column(numCol)
  arrearsSettledEtb: number;

  @Column(numCol)
  totalEtb: number;

  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } })
  npsbQtl: number;

  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } })
  ureaQtl: number;

  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } })
  otherQtl: number;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  recordedBy: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
