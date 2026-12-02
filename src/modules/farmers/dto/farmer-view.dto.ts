import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class GpsViewDto {
  @ApiProperty({ example: 8.54 }) lat: number;
  @ApiProperty({ example: 39.27 }) lng: number;
}

export class FarmViewDto {
  @ApiProperty({ example: 'PLOT-2026-04821' }) id: string;
  @ApiProperty({ example: 'NRLAIS-OR-AD-88492-2024', nullable: true, type: String }) landCertNumber: string | null;
  @ApiProperty({ enum: ['VERIFIED', 'PENDING'], description: 'PENDING: NRLAIS was unavailable when the farm was added' }) landCertStatus: string;
  @ApiProperty() landCertVerified: boolean;
  @ApiProperty({ example: 3.75 }) sizeHa: number;
  @ApiProperty({ nullable: true, type: String, example: 'Owner' }) tenure: string | null;
  @ApiProperty() irrigation: boolean;
  @ApiProperty({ nullable: true, type: String, enum: ['River', 'Dam', 'Well', 'Other'] }) irrigationType: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Awash River Basin Canal' }) irrigationDetail: string | null;
  @ApiProperty({ nullable: true, type: GpsViewDto }) gps: GpsViewDto | null;
  @ApiProperty({ type: [String], description: 'Crops grown in the previous season' }) crops: string[];
  @ApiProperty() version: number;
}

export class DemandLineViewDto {
  @ApiProperty({ example: 'NPSB' }) type: string;
  @ApiProperty() requestedQtl: number;
  @ApiProperty() recommendedQtl: number;
  @ApiProperty({ nullable: true, type: Number }) approvedQtl: number | null;
  @ApiProperty({ example: 'PENDING_REVIEW' }) status: string;
  @ApiPropertyOptional() reviewComment?: string;
  @ApiPropertyOptional({ type: Object, nullable: true, description: 'What the recommended amount was calculated from' }) basis?: Record<string, any> | null;
  @ApiPropertyOptional({ nullable: true, type: String }) recommendedAt?: string | null;
}

export class QualityFlagDto {
  @ApiProperty({ example: 'DEMAND_ANOMALY' }) code: string;
  @ApiProperty({ enum: ['WARNING', 'BLOCKING'] }) severity: string;
  @ApiPropertyOptional() type?: string;
  @ApiProperty() message: string;
}

/**
 * Farmer record as the screens read it. `farms` is the land; the single-farm fields (landCertNumber, farmSizeHa …)
 * summarise it for screens written before farms existed: farmSizeHa is the total of the active farms, the others come
 * from the first farm.
 */
export class FarmerViewDto {
  @ApiProperty({ example: 'FARM-2026-04821' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) firstName: string | null;
  @ApiProperty({ nullable: true, type: String }) middleName: string | null;
  @ApiProperty({ nullable: true, type: String }) lastName: string | null;
  @ApiProperty({ nullable: true, type: String }) motherName: string | null;
  @ApiProperty({ nullable: true, type: String }) faydaId: string | null;
  @ApiProperty({ example: 'VERIFIED_ACTIVE' }) faydaStatus: string;
  @ApiProperty({ nullable: true, type: String, description: 'ATI national farmer registry record' }) atiFarmerId: string | null;
  @ApiProperty({ enum: ['LINKED', 'NOT_FOUND', 'PENDING', 'NOT_CHECKED'] }) atiStatus: string;
  @ApiProperty({ nullable: true, type: String }) nationalIdNumber: string | null;
  @ApiProperty() phone: string;
  @ApiProperty({ nullable: true, type: String }) phoneSecondary: string | null;
  @ApiProperty({ nullable: true, type: String }) gender: string | null;
  @ApiProperty({ nullable: true, type: String }) ageGroup: string | null;
  @ApiProperty({ nullable: true, type: Number }) householdSize: number | null;
  @ApiProperty({ nullable: true, type: String }) educationLevel: string | null;
  @ApiProperty({ nullable: true, type: String }) primaryOccupation: string | null;
  @ApiProperty({ description: "The farmer's kebele on the unit tree" }) adminUnitId: string;
  @ApiProperty() region: string;
  @ApiProperty({ nullable: true, type: String }) zone: string | null;
  @ApiProperty() woreda: string;
  @ApiProperty() kebele: string;
  @ApiProperty() regionId: string;
  @ApiProperty({ nullable: true, type: String }) zoneId: string | null;
  @ApiProperty() woredaId: string;
  @ApiProperty() kebeleId: string;
  @ApiProperty({ nullable: true, type: String }) cooperative: string | null;
  @ApiProperty({ nullable: true, type: String }) pcId: string | null;
  @ApiProperty({ type: [FarmViewDto] }) farms: FarmViewDto[];
  @ApiProperty({ nullable: true, type: String, description: 'First farm' }) landCertNumber: string | null;
  @ApiProperty({ description: 'Every active farm verified in NRLAIS' }) landCertVerified: boolean;
  @ApiProperty({ description: 'Total of the active farms (ha)' }) farmSizeHa: number;
  @ApiProperty({ nullable: true, type: String, description: 'First farm, e.g. "Yes (Awash River Basin Canal)" or "No"' }) irrigationAccess: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'First farm' }) landTenure: string | null;
  @ApiProperty({ type: [String], description: 'Crops of all active farms' }) crops: string[];
  @ApiProperty({ nullable: true, type: String }) targetCrop: string | null;
  @ApiProperty({ example: 'Meher 2026' }) season: string;
  @ApiProperty({ type: [DemandLineViewDto] }) demands: DemandLineViewDto[];
  @ApiProperty({ nullable: true, type: String }) submissionDate: string | null;
  @ApiProperty({ nullable: true, type: String }) daName: string | null;
  @ApiProperty({ nullable: true, type: Number }) creditScore: number | null;
  @ApiProperty() creditArrearsETB: number;
  @ApiProperty({ nullable: true, type: String }) telebirrPhone: string | null;
  @ApiProperty({ nullable: true, type: String }) cbeAccount: string | null;
  @ApiProperty({ nullable: true, type: String }) photoUrl: string | null;
  @ApiProperty({ description: 'The farmer consents to storing their documents' }) consentGiven: boolean;
  @ApiProperty({ nullable: true, type: String, description: 'When the farmer withdrew consent' }) consentWithdrawnAt: string | null;
  @ApiProperty({ example: 'Pending Kebele Review' }) approvalLevel: string;
  @ApiProperty({ nullable: true, type: String }) notes: string | null;
  @ApiProperty({ nullable: true, type: GpsViewDto, description: 'First farm' }) gps: GpsViewDto | null;
  @ApiProperty({ example: 'ONLINE' }) source: string;
  @ApiProperty() version: number;
  @ApiProperty({ nullable: true, type: String }) updatedAt: string | null;
  @ApiProperty({ type: [QualityFlagDto] }) qualityFlags: QualityFlagDto[];
}

/** POST /farmers: the new record plus verification warnings (NRLAIS not found, Fayda pending). */
export class FarmerCreatedDto extends FarmerViewDto {
  @ApiProperty({ type: [String] }) warnings: string[];
}

/** A farmer EFMIS already holds (duplicate registration). `inScope`: the user may open the record. */
export class ExistingFarmerDto {
  @ApiProperty({ example: 'FARM-2026-04821' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty() kebele: string;
  @ApiProperty() inScope: boolean;
}

/** The part of a Fayda record a lookup returns (pre-fills the form; not stored by the lookup). */
export class FaydaPersonDto {
  @ApiProperty({ nullable: true, type: String }) firstName: string | null;
  @ApiProperty({ nullable: true, type: String }) middleName: string | null;
  @ApiProperty({ nullable: true, type: String }) lastName: string | null;
  @ApiProperty({ nullable: true, type: String, enum: ['Male', 'Female'] }) gender: string | null;
  @ApiProperty({ nullable: true, type: String, example: '1981-04-12' }) dateOfBirth: string | null;
  @ApiProperty({ nullable: true, type: String, example: '36-45' }) ageGroup: string | null;
  @ApiProperty({ nullable: true, type: String }) nationalIdNumber: string | null;
}

export class FaydaLookupDto {
  @ApiProperty({ enum: ['VERIFIED', 'PARTIAL', 'INVALID', 'UNAVAILABLE'] }) status: string;
  @ApiProperty({ nullable: true, type: String, description: 'Message from REQ-1.1-003 Error Handling' }) message: string | null;
  @ApiProperty({ nullable: true, type: FaydaPersonDto }) record: FaydaPersonDto | null;
  @ApiProperty({ type: [String], description: 'Fields Fayda did not return (PARTIAL)' }) missing: string[];
}

export class LandLookupDto {
  @ApiProperty({ enum: ['VERIFIED', 'NOT_FOUND', 'UNAVAILABLE'] }) status: string;
  @ApiProperty({ nullable: true, type: String }) message: string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Area registered in NRLAIS (ha)' }) registeredAreaHa: number | null;
}

export class AtiFarmerDto {
  @ApiProperty({ example: 'ATI-0042817' }) atiFarmerId: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ nullable: true, type: String }) faydaId: string | null;
  @ApiProperty({ nullable: true, type: String }) phone: string | null;
  @ApiProperty({ nullable: true, type: String }) region: string | null;
  @ApiProperty({ nullable: true, type: String }) woreda: string | null;
  @ApiProperty({ nullable: true, type: String }) kebele: string | null;
  @ApiProperty({ nullable: true, type: String }) kebeleId: string | null;
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) status: string;
  @ApiProperty({ nullable: true, type: String }) registeredAt: string | null;
}

export class AtiLookupDto {
  @ApiProperty({ enum: ['NO_MATCH', 'MATCH', 'REGISTERED_ELSEWHERE', 'UNAVAILABLE'] }) status: string;
  @ApiProperty({ nullable: true, type: String }) message: string | null;
  @ApiProperty({ nullable: true, type: AtiFarmerDto }) record: AtiFarmerDto | null;
}

export class LookupDuplicatesDto {
  @ApiProperty({ nullable: true, type: ExistingFarmerDto }) byFaydaId: ExistingFarmerDto | null;
  @ApiProperty({ nullable: true, type: ExistingFarmerDto }) byLandCertificate: ExistingFarmerDto | null;
  @ApiProperty({ nullable: true, type: ExistingFarmerDto, description: 'Farmer already linked to the ATI record found' }) byAti: ExistingFarmerDto | null;
}

/** POST /farmers/lookup: Fayda, NRLAIS and ATI answers plus farmers EFMIS already holds. Null: not asked. */
export class FarmerLookupResultDto {
  @ApiProperty({ nullable: true, type: FaydaLookupDto }) fayda: FaydaLookupDto | null;
  @ApiProperty({ nullable: true, type: LandLookupDto }) land: LandLookupDto | null;
  @ApiProperty({ nullable: true, type: AtiLookupDto }) ati: AtiLookupDto | null;
  @ApiProperty({ type: LookupDuplicatesDto }) duplicates: LookupDuplicatesDto;
}

export class FarmerDocumentDto {
  @ApiProperty({ example: 'DOC-MH2K9A1F3C' }) id: string;
  @ApiProperty({ enum: ['PHOTO', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'LAND_CERTIFICATE', 'KEBELE_ID', 'OTHER', 'EVIDENCE'] }) docType: string;
  @ApiProperty({ nullable: true, type: String, description: 'Land certificate: the farm it belongs to' }) farmId: string | null;
  @ApiProperty() fileName: string;
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'application/pdf'], description: 'Type of the stored bytes' }) mimeType: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({ description: 'SHA-256 of the file' }) sha256: string;
  @ApiProperty({ enum: ['ACTIVE', 'REPLACED'], description: 'REPLACED: a newer upload of the same document took its place' }) status: string;
  @ApiProperty({ nullable: true, type: String }) replacedBy: string | null;
  @ApiProperty({ nullable: true, type: String }) consentAt: string | null;
  @ApiProperty({ nullable: true, type: String }) consentTextVersion: string | null;
  @ApiProperty({ nullable: true, type: String }) uploadedAt: string | null;
  @ApiProperty({ example: '/api/farmers/FARM-2026-04821/documents/DOC-MH2K9A1F3C/file' }) url: string;
}

export class ConsentWithdrawnDto {
  @ApiProperty() farmerId: string;
  @ApiProperty({ type: [String], description: 'Documents withdrawn (deleted when their retention ends)' }) withdrawn: string[];
  @ApiProperty({ nullable: true, type: String }) withdrawnAt: string | null;
}

/** One check of a farmer against Fayda, NRLAIS or ATI (the verification log). */
export class VerificationEntryDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: ['FAYDA', 'NRLAIS', 'ATI'] }) kind: string;
  @ApiProperty({ description: 'The Fayda ID, land certificate or ATI query checked' }) subject: string;
  @ApiProperty({ example: 'VERIFIED' }) result: string;
  @ApiProperty({ nullable: true, type: String }) reason: string | null;
  @ApiProperty({ enum: ['SIMULATED', 'API', 'LOCAL', 'LEGACY'] }) source: string;
  @ApiProperty({ nullable: true, type: String, description: 'User who made the check; null for the batch job' }) userId: string | null;
  @ApiProperty({ nullable: true, type: String }) at: string | null;
}

export class RegistryRunDto {
  @ApiProperty({ description: 'Farmers checked' }) checked: number;
  @ApiProperty() faydaVerified: number;
  @ApiProperty() faydaFailed: number;
  @ApiProperty() landVerified: number;
  @ApiProperty() landNotFound: number;
  @ApiProperty() atiLinked: number;
  @ApiProperty() atiNotFound: number;
  @ApiProperty() atiConflict: number;
  @ApiProperty({ description: 'Checks left pending because a registry was unavailable' }) unavailable: number;
  @ApiProperty({ description: 'New change proposals' }) proposals: number;
}

export class ChangeProposalDto {
  @ApiProperty() id: number;
  @ApiProperty() farmerId: string;
  @ApiProperty() farmerName: string;
  @ApiProperty() kebele: string;
  @ApiProperty({ enum: ['FAYDA', 'ATI'] }) source: string;
  @ApiProperty({ enum: ['firstName', 'middleName', 'lastName', 'gender', 'nationalIdNumber', 'phone'] }) field: string;
  @ApiProperty({ nullable: true, type: String }) currentValue: string | null;
  @ApiProperty() proposedValue: string;
  @ApiProperty({ enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'SUPERSEDED'] }) status: string;
  @ApiProperty({ nullable: true, type: String }) createdAt: string | null;
  @ApiProperty({ nullable: true, type: String }) decidedBy: string | null;
  @ApiProperty({ nullable: true, type: String }) decidedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) decisionComment: string | null;
}

export class VerificationIssueDto {
  @ApiProperty() farmerId: string;
  @ApiProperty() name: string;
  @ApiProperty() kebele: string;
  @ApiProperty() adminUnitId: string;
  @ApiProperty({
    type: [String],
    description: 'FAYDA_PENDING | FAYDA_FAILED | LAND_PENDING | LAND_NOT_FOUND | ATI_PENDING | ATI_NOT_CHECKED | ATI_CONFLICT | CHANGES_TO_REVIEW'
  })
  issues: string[];
  @ApiProperty({ nullable: true, type: String, description: 'Last comparison with the registries' }) checkedAt: string | null;
}

export class ReconciliationCountsDto {
  @ApiProperty() farmers: number;
  @ApiProperty() faydaVerified: number;
  @ApiProperty() faydaPending: number;
  @ApiProperty() faydaFailed: number;
  @ApiProperty({ description: 'Active farms' }) farms: number;
  @ApiProperty() landVerified: number;
  @ApiProperty() landPending: number;
  @ApiProperty() landNotFound: number;
  @ApiProperty() atiLinked: number;
  @ApiProperty() atiNotFound: number;
  @ApiProperty() atiPending: number;
  @ApiProperty() atiNotChecked: number;
  @ApiProperty() atiConflict: number;
  @ApiProperty() changesToReview: number;
}

export class ReconciliationRowDto extends ReconciliationCountsDto {
  @ApiProperty() unitId: string;
  @ApiProperty() name: string;
  @ApiProperty() type: string;
}

export class ReconciliationDto {
  @ApiProperty() unitId: string;
  @ApiProperty() unitName: string;
  @ApiProperty({ type: [ReconciliationRowDto], description: 'One row per unit directly below' }) rows: ReconciliationRowDto[];
  @ApiProperty({ type: ReconciliationCountsDto }) totals: ReconciliationCountsDto;
}
