import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

export interface DashboardWidgetConfig {
  id: string;
  title: string;
  visible: boolean;
  order: number;
}

@Entity('dashboard_layouts')
export class DashboardLayout {
  @PrimaryColumn({ type: 'varchar', length: 40 }) userId: string;
  @PrimaryColumn({ type: 'varchar', length: 40 }) role: string;
  @Column({ type: 'jsonb', default: () => `'[]'` }) widgets: DashboardWidgetConfig[];
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}
