import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { QTY } from '../../../../common/utils/decimal';

@Entity('warehouses')
export class Warehouse {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 30 }) code: string;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 160 }) name: string;
  @Column({ type: 'varchar', length: 20, default: 'REGIONAL_DEPOT' }) kind: string;
  @Column({ type: 'text', nullable: true }) address: string | null;
  @Column({ type: 'double precision', nullable: true }) latitude: number | null;
  @Column({ type: 'double precision', nullable: true }) longitude: number | null;
  @Column(QTY()) capacityMt: number;
  @Column({ type: 'varchar', length: 40, nullable: true }) regionId: string | null;
  @Index('idx_warehouses_admin_unit_id')
  @Column({ type: 'varchar', length: 40, nullable: true }) adminUnitId: string | null;
  @Column({ type: 'varchar', length: 12, default: 'ACTIVE' }) status: string;
  @Column({ type: 'int', default: 0 }) sort: number;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('products')
export class Product {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 30 }) sku: string;
  @Column({ type: 'varchar', length: 160 }) name: string;
  @Column({ type: 'varchar', length: 10, default: 'MT' }) unit: string;
  @Column({ type: 'varchar', length: 30, default: 'BAGGED_FERTILIZER' }) cargoType: string;
  @Column({ type: 'boolean', default: true }) active: boolean;
}

@Entity('inventory_balances')
export class InventoryBalance {
  @PrimaryColumn({ type: 'uuid' }) warehouseId: string;
  @PrimaryColumn({ type: 'uuid' }) productId: string;
  @Column(QTY({ default: 0 })) onHandQuantity: number;
  @Column(QTY({ default: 0 })) reservedQuantity: number;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('inventory_transactions')
@Index(['warehouseId', 'productId'])
@Index(['referenceType', 'referenceId'])
export class InventoryTransaction {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) warehouseId: string;
  @Column({ type: 'uuid' }) productId: string;
  @Column({ type: 'varchar', length: 24 }) type: string;
  @Column(QTY()) quantity: number;
  @Column(QTY({ default: 0 })) onHandDelta: number;
  @Column(QTY({ default: 0 })) reservedDelta: number;
  @Column(QTY()) onHandAfter: number;
  @Column(QTY()) reservedAfter: number;
  @Column({ type: 'varchar', length: 12, nullable: true }) referenceType: string | null;
  @Column({ type: 'varchar', length: 60, nullable: true }) referenceId: string | null;
  @Index() @Column({ type: 'uuid', nullable: true }) lotId: string | null;
  @Column({ type: 'text', nullable: true }) notes: string | null;
  @Column({ type: 'varchar', length: 160 }) createdBy: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('inventory_lots')
@Index(['warehouseId', 'productId', 'lotNumber'], { unique: true })
@Index(['warehouseId', 'productId', 'qcStatus'])
export class InventoryLot {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) warehouseId: string;
  @Column({ type: 'uuid' }) productId: string;
  @Column({ type: 'varchar', length: 64 }) lotNumber: string;
  @Column({ type: 'varchar', length: 12, default: 'PASSED' }) qcStatus: string;
  @Column({ type: 'varchar', length: 80, nullable: true }) qcReference: string | null;
  @Column({ type: 'text', nullable: true }) qcNotes: string | null;
  @Column({ type: 'varchar', length: 160, nullable: true }) qcDecidedBy: string | null;
  @Column({ type: 'timestamptz', nullable: true }) qcDecidedAt: Date | null;
  @Column({ type: 'date', nullable: true }) expiryDate: string | null;
  @Column(QTY({ default: 0 })) onHandQuantity: number;
  @Column(QTY({ default: 0 })) reservedQuantity: number;
  @Column({ type: 'uuid', nullable: true }) sourceLotId: string | null;
  @Column({ type: 'timestamptz', default: () => 'now()' }) receivedAt: Date;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('inventory_allocations')
@Index(['referenceType', 'referenceId'])
@Index(['lotId'])
export class InventoryAllocation {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'varchar', length: 12 }) referenceType: string;
  @Column({ type: 'varchar', length: 60 }) referenceId: string;
  @Column({ type: 'uuid' }) lotId: string;
  @Column({ type: 'uuid' }) warehouseId: string;
  @Column({ type: 'uuid' }) productId: string;
  @Column(QTY({ default: 0 })) reservedQuantity: number;
  @Column(QTY({ default: 0 })) consumedQuantity: number;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}
