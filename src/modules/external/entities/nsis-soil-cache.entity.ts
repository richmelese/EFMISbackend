import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('nsis_soil_cache')
export class NsisSoilCache {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  id: string;

  @Column({ name: 'unit_id', type: 'varchar', length: 40 })
  unitId: string;

  @Column({ name: 'unit_type', type: 'varchar', length: 20 })
  unitType: string;

  @Column({ name: 'n_deficiency_pct', type: 'double precision' })
  nDeficiencyPct: number;

  @Column({ name: 'p_deficiency_pct', type: 'double precision' })
  pDeficiencyPct: number;

  @Column({ name: 's_deficiency_pct', type: 'double precision' })
  sDeficiencyPct: number;

  @Column({ name: 'b_deficiency_pct', type: 'double precision' })
  bDeficiencyPct: number;

  @Column({ name: 'zn_deficiency_pct', type: 'double precision' })
  znDeficiencyPct: number;

  @Column({ name: 'k_deficiency_pct', type: 'double precision' })
  kDeficiencyPct: number;

  @Column({ name: 'acidic_area_pct', type: 'double precision' })
  acidicAreaPct: number;

  @Column({ name: 'avg_ph', type: 'double precision' })
  avgPh: number;

  @Column({ name: 'organic_matter_pct', type: 'double precision' })
  organicMatterPct: number;

  @Column({ name: 'recommended_npsb_kg_ha', type: 'double precision' })
  recommendedNpsbKgHa: number;

  @Column({ name: 'recommended_urea_kg_ha', type: 'double precision' })
  recommendedUreaKgHa: number;

  @Column({ type: 'varchar', length: 10 })
  confidence: string;

  @Column({ name: 'verified_pct', type: 'double precision', default: 85.0 })
  verifiedPct: number;

  @Column({ name: 'soil_cores', type: 'int' })
  soilCores: number;

  @Column({ name: 'soil_type', type: 'varchar', length: 80, nullable: true })
  soilType: string | null;

  @Column({ name: 'data_version', type: 'varchar', length: 30 })
  dataVersion: string;

  @Column({ name: 'fetched_at', type: 'timestamptz' })
  fetchedAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

