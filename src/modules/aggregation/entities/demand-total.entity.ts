import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { NUMERIC } from '../../../common/utils/decimal';

export const TOTAL_STAGES = ['KEBELE_APPROVED', 'WOREDA_APPROVED', 'ZONE_APPROVED', 'REGION_APPROVED'] as const;
export type TotalStage = (typeof TOTAL_STAGES)[number];

/** Fertilizer type of the row holding a unit's total over every type (with the distinct farmer count). */
export const ALL_TYPES = 'ALL';

/**
 * Approved demand of a unit (kebele → national) for a season, stage and fertilizer type (REQ-1.2-001). Kept up to date
 * by event (TotalsService) and rebuilt nightly; the drill-down reads only these rows.
 */
@Entity('demand_totals')
@Index('idx_demand_totals_season_parent', ['seasonId', 'parentUnitId', 'stage'])
export class DemandTotal {
  @PrimaryColumn({ name: 'season_id', type: 'varchar', length: 40 })
  seasonId: string;

  @PrimaryColumn({ name: 'unit_id', type: 'varchar', length: 40 })
  unitId: string;

  @PrimaryColumn({ type: 'varchar', length: 20 })
  stage: TotalStage;

  @PrimaryColumn({ name: 'fertilizer_type', type: 'varchar', length: 40 })
  fertilizerType: string;

  @Column({ name: 'unit_type', type: 'varchar', length: 20 })
  unitType: string;

  @Column({ name: 'parent_unit_id', type: 'varchar', length: 40, nullable: true })
  parentUnitId: string | null;

  @Column(NUMERIC(16, 2, { default: 0 }))
  quintals: number;

  @Column({ name: 'farmer_count', type: 'int', default: 0 })
  farmerCount: number;

  @Column({ name: 'last_event_at', type: 'timestamptz', nullable: true })
  lastEventAt: Date | null;

  @Column({ name: 'last_rebuild_at', type: 'timestamptz', nullable: true })
  lastRebuildAt: Date | null;
}

export interface TotalsDifference {
  unitId: string;
  stage: TotalStage;
  fertilizerType: string;
  storedQtl: number;
  recomputedQtl: number;
  storedFarmers: number;
  recomputedFarmers: number;
}

/** One nightly rebuild: how long it took and where the stored totals differed from the recomputed ones. */
@Entity('demand_totals_checks')
@Index('idx_demand_totals_checks_season', ['seasonId', 'runAt'])
export class DemandTotalsCheck {
  @PrimaryGeneratedColumn('increment', { type: 'bigint' })
  id: string;

  @Column({ name: 'season_id', type: 'varchar', length: 40 })
  seasonId: string;

  @Column({ name: 'run_at', type: 'timestamptz', default: () => 'now()' })
  runAt: Date;

  @Column({ name: 'duration_ms', type: 'int' })
  durationMs: number;

  @Column({ name: 'row_count', type: 'int' })
  rowCount: number;

  @Column({ name: 'difference_count', type: 'int' })
  differenceCount: number;

  /** The first differences found (at most 200) */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  differences: TotalsDifference[];
}
