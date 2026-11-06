import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('weather_cache')
export class WeatherCache {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  id: string;

  @Column({ name: 'unit_id', type: 'varchar', length: 40 })
  unitId: string;

  @Column({ name: 'unit_type', type: 'varchar', length: 20 })
  unitType: string;

  @Column({ name: 'drought_risk', type: 'varchar', length: 20 })
  droughtRisk: string;

  @Column({ name: 'flood_risk', type: 'varchar', length: 20, default: 'LOW' })
  floodRisk: string;

  @Column({ name: 'rainfall_anomaly_pct', type: 'double precision' })
  rainfallAnomalyPct: number;

  @Column({ name: 'seasonal_forecast', type: 'varchar', length: 100 })
  seasonalForecast: string;

  @Column({ type: 'varchar', length: 10 })
  confidence: string;

  @Column({ name: 'data_version', type: 'varchar', length: 30 })
  dataVersion: string;

  @Column({ name: 'fetched_at', type: 'timestamptz' })
  fetchedAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

