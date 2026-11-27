import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from "typeorm";
import { NUMERIC } from "../../../common/utils/decimal";
import { Farmer } from "./farmer.entity";

export const IRRIGATION_TYPES = ["River", "Dam", "Well", "Other"] as const;

/**
 * A piece of land a farmer cultivates (REQ-1.1-001): land certificate (NRLAIS), size, tenure, irrigation, GPS and the
 * crops grown in the previous season. A farmer has one or more farms; a land certificate belongs to one active farm.
 */
@Entity("farms")
export class Farm {
  /** PLOT-YYYY-XXXXX */
  @PrimaryColumn({ type: "varchar", length: 20 })
  id: string;

  @Index("IDX_farms_farmer_id")
  @Column({ type: "varchar", length: 20 })
  farmerId: string;

  @ManyToOne(() => Farmer, (f) => f.farms, { onDelete: "CASCADE" })
  @JoinColumn({ name: "farmer_id" })
  farmer?: Farmer;

  @Index("uq_farms_land_cert_active", { unique: true, where: "active" })
  @Column({ type: "varchar", length: 60, nullable: true })
  landCertNumber: string | null;

  /** VERIFIED in NRLAIS, PENDING (NRLAIS unavailable when the farm was registered), NOT_FOUND (a repeated check) */
  @Column({ type: "varchar", length: 20, default: "PENDING" }) landCertStatus:
    | "VERIFIED"
    | "PENDING"
    | "NOT_FOUND";

  /** Cultivated area in hectares, 2 decimals */
  @Column(NUMERIC(10, 2)) sizeHa: number;

  /** Owner | Tenant | Sharecropper | Other */
  @Column({ type: "varchar", length: 20, nullable: true }) tenure:
    | string
    | null;

  @Column({ type: "boolean", default: false }) irrigation: boolean;

  /** River | Dam | Well | Other (when irrigation) */
  @Column({ type: "varchar", length: 20, nullable: true }) irrigationType:
    | string
    | null;

  /** Free-text source, e.g. "Awash River Basin Canal" */
  @Column({ type: "varchar", length: 120, nullable: true }) irrigationDetail:
    | string
    | null;

  @Column(NUMERIC(9, 6, { nullable: true })) gpsLat: number | null;
  @Column(NUMERIC(9, 6, { nullable: true })) gpsLng: number | null;

  /** Crops grown in the previous season */
  @Column({ type: "jsonb", default: () => `'[]'` }) crops: string[];

  @Column({ type: "boolean", default: true }) active: boolean;

  @VersionColumn() version: number;
  @CreateDateColumn({ type: "timestamptz" }) createdAt: Date;
  @UpdateDateColumn({ type: "timestamptz" }) updatedAt: Date;
}
