import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';


@Entity('tenders')
export class Tender {
  @PrimaryColumn({ type: 'varchar', length: 60 }) tenderNo: string;
  @Column({ type: 'text', nullable: true }) description: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) stage: string | null;
  @Column({ type: 'varchar', length: 20, nullable: true }) deadline: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) budgetAllocatedEtb: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) forexRequiredUsd: string | null;
  @Column({ type: 'varchar', length: 120, nullable: true }) forexStatus: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) lcIssuingBank: string | null;
  @Column({ type: 'varchar', length: 120, nullable: true }) lcStatus: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) lowestBidder: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) complianceStatus: string | null;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('vessels')
export class Vessel {
  @PrimaryColumn({ type: 'varchar', length: 20 }) imo: string;
  @Column({ type: 'varchar', length: 160 }) name: string;
  @Column({ type: 'varchar', length: 120, nullable: true }) cargo: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) origin: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) laycan: string | null;
  @Column({ type: 'varchar', length: 30, nullable: true }) etaDjibouti: string | null;
  @Column({ type: 'varchar', length: 200, nullable: true }) berthingStatus: string | null;
  @Column({ type: 'varchar', length: 40, nullable: true }) unloadingRateTpd: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) demurrageRisk: string | null;
  @Column({ type: 'jsonb', default: () => `'[]'` }) destinationDepots: string[];
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('quality_inspections')
export class QualityInspection {
  @PrimaryColumn({ type: 'varchar', length: 40 }) sampleId: string;
  @Column({ type: 'jsonb' }) data: any;
  @Column({ type: 'varchar', length: 30 }) verdict: string;
  @Column({ type: 'varchar', length: 20, nullable: true }) inspectionDate: string | null;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}


@Entity('logistics_bottlenecks')
export class LogisticsBottleneck {
  @PrimaryGeneratedColumn() id: number;
  @Column({ type: 'varchar', length: 200 }) location: string;
  @Column({ type: 'double precision' }) delayHours: number;
  @Column({ type: 'text', nullable: true }) cause: string | null;
}

@Entity('ecx_prices')
export class EcxPrice {
  @PrimaryColumn({ type: 'varchar', length: 160 }) commodity: string;
  @Column({ type: 'double precision' }) priceEtbPerQtl: number;
  @Column({ type: 'varchar', length: 20, nullable: true }) trend: string | null;
  @Column({ type: 'int', default: 0 }) sort: number;
}

@Entity('integration_sync_state')
export class IntegrationSyncState {
  @PrimaryColumn({ type: 'varchar', length: 40 }) feedKey: string;
  @Column({ type: 'varchar', length: 120 }) label: string;
  @Column({ type: 'timestamptz', nullable: true }) lastSyncedAt: Date | null;
  @Column({ type: 'int', default: 1440 }) slaMinutes: number;
  @Column({ type: 'varchar', length: 20, default: 'HEALTHY' }) status: string;
  @Column({ type: 'text', nullable: true }) lastError: string | null;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}
