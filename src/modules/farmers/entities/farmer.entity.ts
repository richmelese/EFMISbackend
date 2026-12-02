import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
} from "typeorm";
import { FarmerDemand } from "./farmer-demand.entity";
import { Farm } from "./farm.entity";
import type { DemandSubmission } from "../../demand/entities/demand-submission.entity";

/**
 * Farmer registry record (REQ-1.1-001): identity, contact and location; land lives in `farms`.
 * Season, approval and demand fields stay here until Phase 3 moves them to demand submissions (one record per farmer
 * per season until then).
 * approvalLevel values: 'Pending Kebele Review' | 'Kebele Approved' | 'Returned for Revision' |
 * 'Rejected by Kebele' | 'Partially Approved • Revision Requested' | 'Woreda Approved' | 'Zone Approved' | 'Region Approved'
 */
@Entity("farmers")
@Index(["kebeleId"])
@Index("IDX_farmers_admin_unit_id", ["adminUnitId"])
@Index(["regionId"])
export class Farmer {
  /** FARM-YYYY-XXXXX */
  @PrimaryColumn({ type: "varchar", length: 20 })
  id: string;

  @Column({ type: "varchar", length: 80, nullable: true }) firstName:
    | string
    | null;
  @Column({ type: "varchar", length: 80, nullable: true }) middleName:
    | string
    | null;
  @Column({ type: "varchar", length: 80, nullable: true }) lastName:
    | string
    | null;
  @Column({ type: "varchar", length: 240 }) name: string;
  @Column({ type: "varchar", length: 160, nullable: true }) motherName:
    | string
    | null;

  @Index("uq_farmers_fayda_active", {
    unique: true,
    where: "fayda_id IS NOT NULL AND deleted = false",
  })
  @Column({ type: "varchar", length: 40, nullable: true })
  faydaId: string | null;

  /** VERIFIED_ACTIVE | FAYDA_VERIFICATION_PENDING | FAYDA_VERIFICATION_FAILED (a repeated check: Fayda does not know the ID) */
  @Column({
    type: "varchar",
    length: 40,
    default: "FAYDA_VERIFICATION_PENDING",
  })
  faydaStatus: string;

  /** The farmer's record in the ATI national farmer registry (REQ-1.5-003) */
  @Index("uq_farmers_ati_active", {
    unique: true,
    where: "ati_farmer_id IS NOT NULL AND deleted = false",
  })
  @Column({ type: "varchar", length: 40, nullable: true })
  atiFarmerId: string | null;

  /**
   * LINKED | NOT_FOUND | PENDING (registry unavailable) | NOT_CHECKED (registered before the check existed) |
   * CONFLICT (ATI holds the farmer in another kebele, or its record is linked to another farmer)
   */
  @Column({ type: "varchar", length: 20, default: "NOT_CHECKED" })
  atiStatus: string;

  @Column({ type: "varchar", length: 40, nullable: true }) nationalIdNumber:
    | string
    | null;
  @Column({ type: "varchar", length: 20 }) phone: string;
  @Column({ type: "varchar", length: 20, nullable: true }) phoneSecondary:
    | string
    | null;
  @Column({ type: "varchar", length: 10, nullable: true }) gender:
    | string
    | null;
  @Column({ type: "varchar", length: 10, nullable: true }) ageGroup:
    | string
    | null;
  @Column({ type: "int", nullable: true }) householdSize: number | null;
  @Column({ type: "varchar", length: 20, nullable: true }) educationLevel:
    | string
    | null;
  @Column({ type: "varchar", length: 80, nullable: true }) primaryOccupation:
    | string
    | null;

  /** The farmer's kebele on the unit tree (scope); the legacy chain below is derived from it */
  @Column({ type: "varchar", length: 40 }) adminUnitId: string;

  /** Region or city administration */
  @Column({ type: "varchar", length: 40 }) regionId: string;
  /** Null under a special woreda or a city administration */
  @Column({ type: "varchar", length: 40, nullable: true }) zoneId:
    | string
    | null;
  /** Woreda or special woreda */
  @Column({ type: "varchar", length: 40 }) woredaId: string;
  @Column({ type: "varchar", length: 40 }) kebeleId: string;
  /** Denormalised display names (frontend shape) */
  @Column({ type: "varchar", length: 160 }) region: string;
  @Column({ type: "varchar", length: 160, nullable: true }) zone:
    | string
    | null;
  @Column({ type: "varchar", length: 160 }) woreda: string;
  @Column({ type: "varchar", length: 160 }) kebele: string;

  /** The primary cooperative (admin unit of type PC) this farmer belongs to */
  @Column({ type: "varchar", length: 40, nullable: true }) pcId: string | null;

  @Column({ type: "varchar", length: 240, nullable: true }) cooperative:
    | string
    | null;

  @Column({ type: "varchar", length: 120, nullable: true }) targetCrop:
    | string
    | null;
  /** Seasonal demand moved to demand_submissions (Phase 3 Stage A); retained on view for backwards compatibility */
  season?: string;
  @Column({ type: "varchar", length: 10, nullable: true }) submissionDate:
    | string
    | null;

  @Column({ type: "varchar", length: 40, nullable: true }) daUserId:
    | string
    | null;
  @Column({ type: "varchar", length: 160, nullable: true }) daName:
    | string
    | null;
  @Column({ type: "int", nullable: true }) creditScore: number | null;
  @Column({ type: "double precision", default: 0 }) creditArrearsEtb: number;
  @Column({ type: "varchar", length: 20, nullable: true }) telebirrPhone:
    | string
    | null;
  @Column({ type: "varchar", length: 30, nullable: true }) cbeAccount:
    | string
    | null;
  @Column({ type: "varchar", length: 240, nullable: true }) photoUrl:
    | string
    | null;

  /**
   * approvalLevel is dynamically derived from seasonal demand submissions and package approvals.
   * Dropped as a physical column in Stage D (REQ-1.4-010 schema cleanup).
   */
  approvalLevel?: string;

  @Column({ type: "text", nullable: true }) notes: string | null;
  @Column({ type: "boolean", default: false }) consentGiven: boolean;
  /** Last comparison with Fayda / NRLAIS / ATI by the batch job (oldest first) */
  @Index("IDX_farmers_registry_checked_at")
  @Column({ type: "timestamptz", nullable: true })
  registryCheckedAt: Date | null;
  /** When the farmer withdrew consent for storing their documents (REQ-1.1-002 Privacy) */
  @Column({ type: "timestamptz", nullable: true }) consentWithdrawnAt:
    | Date
    | null;

  /** ONLINE | OFFLINE_SYNC */
  @Column({ type: "varchar", length: 20, default: "ONLINE" }) source: string;

  @Index("uq_farmers_client_uuid", {
    unique: true,
    where: "client_uuid IS NOT NULL",
  })
  @Column({ type: "varchar", length: 80, nullable: true })
  clientUuid: string | null;

  @Column({ type: "varchar", length: 80, nullable: true }) deviceId:
    | string
    | null;

  @VersionColumn() version: number;
  @Column({ type: "boolean", default: false }) deleted: boolean;
  @CreateDateColumn({ type: "timestamptz" }) createdAt: Date;
  @UpdateDateColumn({ type: "timestamptz" }) updatedAt: Date;

  @OneToMany(() => Farm, (f) => f.farmer)
  farms: Farm[];

  @OneToMany("DemandSubmission", "farmer")
  demandSubmissions: DemandSubmission[];

  @OneToMany(() => FarmerDemand, (d) => d.farmer, { cascade: true })
  demands: FarmerDemand[];
}
