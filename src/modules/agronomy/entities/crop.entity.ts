import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** A crop farmers grow. One list feeds "crops last season", "main crop this season" and the recommendation rates. */
@Entity('crops')
export class Crop {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  id: string;

  @Column({ type: 'varchar', length: 120, unique: true })
  name: string;

  @Column({ type: 'varchar', length: 160, nullable: true })
  nameAm: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  nameOm: string | null;

  /** Nitrogen-fixing crops get little urea. */
  @Column({ type: 'boolean', default: false })
  isLegume: boolean;

  /** Percent of urea the next crop saves after this one (nitrogen left in the soil). 0 = none. */
  @Column({ type: 'double precision', default: 0 })
  nitrogenCreditPct: number;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @Column({ type: 'int', default: 0 })
  sort: number;

  /** Quintals per hectare by fertilizer code, e.g. { NPSB: 1.0, UREA: 0.8 } */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  rates: Record<string, number>;

  /** Optional upper limits per fertilizer code (urea on teff, for example) */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  maxRates: Record<string, number>;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
