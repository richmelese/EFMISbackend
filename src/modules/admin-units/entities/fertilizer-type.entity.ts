import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('fertilizer_types')
export class FertilizerType {
  @PrimaryColumn({ type: 'varchar', length: 20 })
  code: string;

  @Column({ type: 'varchar', length: 160 })
  name: string;

  @Column({ type: 'varchar', length: 40, nullable: true })
  unit: string | null;

  @Column({ type: 'varchar', length: 12, nullable: true })
  color: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @Column({ type: 'int', default: 0 })
  sort: number;

  /** NPSB and urea cannot be switched off. */
  @Column({ type: 'boolean', default: false })
  builtIn: boolean;

  @Column({
    type: 'numeric',
    precision: 10,
    scale: 2,
    nullable: true,
    transformer: {
      to: (v: number | null) => v,
      from: (v: string | null) => (v === null || v === undefined ? null : Number(v))
    }
  })
  priceEtbPerQtl: number | null;
}
