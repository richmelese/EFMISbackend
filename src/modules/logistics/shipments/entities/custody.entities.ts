import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { QTY } from '../../../../common/utils/decimal';

@Entity('shipment_scan_events')
@Index(['shipmentId', 'scannedAt'])
export class ShipmentScanEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) shipmentId: string;
  @Column({ type: 'uuid', nullable: true }) tripId: string | null;
  @Column({ type: 'varchar', length: 24 }) scanType: string;
  @Column({ type: 'varchar', length: 64 }) lotNumber: string;
  @Column({ type: 'int', nullable: true }) bagCount: number | null;
  @Column({ type: 'varchar', length: 10 }) result: string;
  @Column({ type: 'varchar', length: 40 }) scannedBy: string;
  @Column({ type: 'varchar', length: 160 }) scannedByName: string;
  @Column({ type: 'varchar', length: 64, nullable: true }) deviceSerial: string | null;
  @Column({ type: 'uuid', nullable: true }) warehouseId: string | null;
  @Column({ type: 'double precision', nullable: true }) latitude: number | null;
  @Column({ type: 'double precision', nullable: true }) longitude: number | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) locationLabel: string | null;
  @Column({ type: 'text', nullable: true }) notes: string | null;
  @Index({ unique: true, where: 'client_scan_id IS NOT NULL' }) @Column({ type: 'varchar', length: 80, nullable: true }) clientScanId: string | null;
  @Column({ type: 'timestamptz' }) scannedAt: Date;
  @CreateDateColumn({ type: 'timestamptz' }) receivedAt: Date;
}

@Entity('security_incidents')
@Index(['status', 'occurredAt'])
export class SecurityIncident {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 20 }) incidentNumber: string;
  @Index() @Column({ type: 'uuid', nullable: true }) shipmentId: string | null;
  @Index() @Column({ type: 'uuid', nullable: true }) tripId: string | null;
  @Column({ type: 'uuid', nullable: true }) truckId: string | null;
  @Column({ type: 'varchar', length: 24 }) incidentType: string;
  @Column({ type: 'varchar', length: 10, default: 'HIGH' }) severity: string;
  @Column({ type: 'text' }) description: string;
  @Column({ type: 'timestamptz' }) occurredAt: Date;
  @Column({ type: 'double precision', nullable: true }) latitude: number | null;
  @Column({ type: 'double precision', nullable: true }) longitude: number | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) locationLabel: string | null;
  @Column(QTY({ nullable: true })) quantityAffectedMt: number | null;
  @Column({ type: 'varchar', length: 64, nullable: true }) policeReportNo: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) policeStation: string | null;
  @Column({ type: 'varchar', length: 14, default: 'OPEN' }) status: string;
  @Column({ type: 'text', nullable: true }) resolution: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) resolvedBy: string | null;
  @Column({ type: 'timestamptz', nullable: true }) resolvedAt: Date | null;
  @Column({ type: 'varchar', length: 40 }) reportedBy: string;
  @Column({ type: 'varchar', length: 160 }) reportedByName: string;
  @Column({ type: 'varchar', length: 40, nullable: true }) alertId: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}
