import { Column, CreateDateColumn, Entity, JoinColumn, OneToOne, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { AreaGeometry } from '../../../common/utils/area-geo';
import { AdminUnit } from './admin-unit.entity';

/** Simplified GeoJSON outline of one admin unit (decision P6). Regions today; zones and woredas can be added later. */
@Entity('admin_unit_boundaries')
export class AdminUnitBoundary {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  unitId: string;

  @OneToOne(() => AdminUnit, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'unit_id' })
  unit?: AdminUnit;

  /** GeoJSON Polygon or MultiPolygon geometry, coordinates [lng, lat] */
  @Column({ type: 'jsonb' })
  geometry: AreaGeometry;

  @Column({ type: 'double precision' })
  minLng: number;

  @Column({ type: 'double precision' })
  minLat: number;

  @Column({ type: 'double precision' })
  maxLng: number;

  @Column({ type: 'double precision' })
  maxLat: number;

  @Column({ type: 'varchar', length: 80 })
  source: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
