import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested
} from 'class-validator';
import { RULES } from '../../../common/constants/rules';
import { IRRIGATION_TYPES } from '../entities/farm.entity';
import { PageQueryDto } from '../../../common/dto/pagination.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const emptyToUndefined = ({ value }: { value: unknown }) => {
  const v = typeof value === 'string' ? value.trim() : value;
  return v === '' || v === null ? undefined : v;
};

export class DemandLineDto {
  @ApiProperty({ example: 'NPSB', description: 'Code of an active fertilizer type (Admin > Agronomy)' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,19}$/)
  type: string;

  @ApiProperty({ example: 7.5, description: 'Requested quantity (quintals)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  requestedQtl: number;
}

export class GpsDto {
  @ApiProperty({ example: 8.5 }) @IsNumber() @Min(3) @Max(15) lat: number;
  @ApiProperty({ example: 39.27 }) @IsNumber() @Min(33) @Max(48) lng: number;
}

/** One farm (land certificate, size, tenure, irrigation, GPS, previous-season crops). */
export class FarmInputDto {
  @ApiProperty({ example: 'NRLAIS-OR-AD-99001-2025' }) @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) landCertNumber: string;
  @ApiProperty({ example: 1.25, description: 'Hectares, 2 decimals' }) @Type(() => Number) @IsNumber() sizeHa: number;
  @ApiPropertyOptional({ enum: RULES.landTenures }) @IsOptional() @IsIn(RULES.landTenures) tenure?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() irrigation?: boolean;
  @ApiPropertyOptional({ enum: IRRIGATION_TYPES }) @IsOptional() @IsIn(IRRIGATION_TYPES) irrigationType?: string;
  @ApiPropertyOptional({ example: 'Awash River Basin Canal' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(120) irrigationDetail?: string;
  @ApiPropertyOptional({ type: () => GpsDto }) @IsOptional() @ValidateNested() @Type(() => GpsDto) gps?: GpsDto;
  @ApiPropertyOptional({ type: [String], description: 'Crops grown in the previous season' }) @IsOptional() @IsArray() @IsString({ each: true }) crops?: string[];
}

/** An additional farm given while registering (the first farm is the main registration body). */
export class ExtraFarmDto {
  @ApiPropertyOptional({ example: 'NRLAIS-OR-AD-99002-2025', description: 'Optional; verified in NRLAIS when given' }) @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) landCertNumber?: string;
  @ApiProperty({ example: 1.25, description: 'Hectares, 2 decimals' }) @Type(() => Number) @IsNumber() sizeHa: number;
  @ApiPropertyOptional({ enum: RULES.landTenures }) @IsOptional() @IsIn(RULES.landTenures) tenure?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() irrigation?: boolean;
  @ApiPropertyOptional({ enum: IRRIGATION_TYPES }) @IsOptional() @IsIn(IRRIGATION_TYPES) irrigationType?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) irrigationDetail?: string;
  @ApiPropertyOptional({ type: () => GpsDto }) @IsOptional() @ValidateNested() @Type(() => GpsDto) gps?: GpsDto;
  @ApiPropertyOptional({ type: [String], description: 'Crops grown in the previous season' }) @IsOptional() @IsArray() @IsString({ each: true }) crops?: string[];
}

/** Farm edit (the land certificate is fixed: remove the farm and add a new one instead). */
export class UpdateFarmDto extends PartialType(OmitType(FarmInputDto, ['landCertNumber'] as const)) {
  @ApiPropertyOptional({ description: 'Optimistic concurrency: the farm version last read by the client' })
  @IsOptional()
  @IsInt()
  version?: number;
}

export class RemoveFarmDto {
  @ApiProperty({ example: 'Plot sold to a neighbour' }) @IsString() @MinLength(3) reason: string;
}

/** REQ-1.1-001 farmer registration (DA screen). Business-rule checks (phone format, farm size, name) run in the service. */
export class RegisterFarmerDto {
  @ApiProperty({ example: 'Abebe' }) @Transform(trim) @IsString() @MinLength(1) firstName: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() middleName?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() lastName?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() motherName?: string;
  @ApiPropertyOptional({ example: 'FAN-9482-1049-3821' }) @IsOptional() @Transform(trim) @IsString() faydaId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() nationalIdNumber?: string;
  @ApiProperty({ example: '0911223344' }) @Transform(trim) @IsString() phone: string;
  @ApiPropertyOptional() @Transform(emptyToUndefined) @IsOptional() @IsString() phoneSecondary?: string;
  @ApiPropertyOptional({ example: '0911223344', description: 'TeleBirr mobile money number (defaults to primary phone when omitted)' })
  @Transform(emptyToUndefined) @IsOptional() @IsString() @MaxLength(20) telebirrPhone?: string | null;
  @ApiPropertyOptional({ example: '1000234567890', description: 'Commercial Bank of Ethiopia (CBE) or partner bank account number' })
  @Transform(trim) @IsOptional() @IsString() @MaxLength(30) cbeAccount?: string | null;
  @ApiPropertyOptional({ enum: RULES.genders }) @IsOptional() @IsIn(RULES.genders) gender?: string;
  @ApiPropertyOptional({ enum: RULES.ageGroups }) @IsOptional() @IsIn(RULES.ageGroups) ageGroup?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(40) householdSize?: number;
  @ApiPropertyOptional({ enum: RULES.educationLevels }) @IsOptional() @IsIn(RULES.educationLevels) educationLevel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() primaryOccupation?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() cooperativeMember?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() cooperative?: string;
  @ApiPropertyOptional({ description: 'Primary cooperative (admin unit id) the farmer belongs to; must be under the farmer kebele' }) @IsOptional() @IsString() pcId?: string;
  @ApiPropertyOptional({ example: 'KEB-01' }) @IsOptional() @IsString() kebeleId?: string;
  // First farm (more farms are added on the farmer profile)
  @ApiPropertyOptional({ example: 'NRLAIS-OR-AD-99001-2025', description: 'Optional for now; verified in NRLAIS when given' }) @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) landCertNumber?: string;
  @ApiProperty({ example: 3.75, description: 'Hectares, 2 decimals' }) @Type(() => Number) @IsNumber() farmSizeHa: number;
  @ApiPropertyOptional({ enum: RULES.landTenures }) @IsOptional() @IsIn(RULES.landTenures) landTenure?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() irrigationAccess?: boolean;
  @ApiPropertyOptional({ description: 'River, Dam, Well, Other, or a free-text source (kept as detail)' }) @IsOptional() @IsString() irrigationType?: string;
  @ApiPropertyOptional({ example: 'Awash River Basin Canal' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(120) irrigationDetail?: string;
  @ApiPropertyOptional({ type: [String], description: 'Crops grown in the previous season' }) @IsOptional() @IsArray() @IsString({ each: true }) crops?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() targetCrop?: string;
  @ApiPropertyOptional({ example: 'Meher 2026' }) @IsOptional() @IsString() season?: string;
  @ApiPropertyOptional({ type: [DemandLineDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DemandLineDto) demands?: DemandLineDto[];
  @ApiPropertyOptional({ example: 7.5 }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) reqNpsb?: number;
  @ApiPropertyOptional({ example: 9 }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) reqUrea?: number;
  @ApiPropertyOptional({ type: GpsDto }) @IsOptional() @ValidateNested() @Type(() => GpsDto) gps?: GpsDto;
  @ApiPropertyOptional({ type: [ExtraFarmDto], description: 'More farms of the same farmer; the recommendation uses the total size' })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => ExtraFarmDto) extraFarms?: ExtraFarmDto[];
  @ApiPropertyOptional({ type: Object, example: { fayda: true, land: false, ati: false }, description: 'Checks the officer confirmed by hand instead of the registry (recorded as manual, under their name)' })
  @IsOptional() @IsObject() manualChecks?: { fayda?: boolean; land?: boolean; ati?: boolean };
  @ApiPropertyOptional() @IsOptional() @IsBoolean() consent?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() notes?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() clientUuid?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() deviceId?: string;
  @ApiPropertyOptional({ example: '2026-08-25 08:00:00' }) @IsOptional() @IsString() clientTimestamp?: string;
}

/**
 * Editable fields of a pending record (identity, land certificate and kebele are fixed). The farm fields (farmSizeHa,
 * landTenure, irrigation, gps, crops) edit the farmer's only farm; with several farms, edit each farm instead.
 */
export class UpdateFarmerDto extends PartialType(OmitType(RegisterFarmerDto, ['firstName', 'landCertNumber', 'faydaId', 'kebeleId'] as const)) {
  @ApiPropertyOptional({ description: 'Optimistic concurrency: the version last read by the client' })
  @IsOptional()
  @IsInt()
  version?: number;
}

export class DeleteFarmerDto {
  @ApiProperty({ example: 'Duplicate entry captured twice' }) @IsString() @MinLength(3) reason: string;
}

export class ListFarmersQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Name, farmer id, Fayda id, land certificate, phone or kebele (contains)' }) @IsOptional() @IsString() q?: string;
  @ApiPropertyOptional({ description: 'Unit on the unit tree; farmers in it and below' }) @IsOptional() @IsString() unitId?: string;
  @ApiPropertyOptional({ enum: ['VERIFIED_ACTIVE', 'FAYDA_VERIFICATION_PENDING'] }) @IsOptional() @IsString() faydaStatus?: string;
  @ApiPropertyOptional({ enum: RULES.genders }) @IsOptional() @IsString() gender?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() kebeleId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() woredaId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() regionId?: string;
  @ApiPropertyOptional({ description: 'Approval level, or several separated by commas' }) @IsOptional() @IsString() approvalLevel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() season?: string;
  @ApiPropertyOptional({ description: 'Demand line status' }) @IsOptional() @IsString() status?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() minRequestedQtl?: number;
  @ApiPropertyOptional({ enum: ['name', 'date', 'farmSize', 'id'] }) @IsOptional() @IsString() sort?: string;
  @ApiPropertyOptional({ enum: ['asc', 'desc'] }) @IsOptional() @IsString() order?: string;
}

/** POST /farmers/lookup: what the DA has typed so far (any of the three). */
export class FarmerLookupDto {
  @ApiPropertyOptional({ example: 'FAN-9482-1049-3821' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) faydaId?: string;
  @ApiPropertyOptional({ example: 'NRLAIS-OR-AD-99001-2025' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) landCertNumber?: string;
  @ApiPropertyOptional({ description: 'Kebele being registered in (default: your own kebele); decides "registered elsewhere" in ATI', example: 'KEB-01' })
  @IsOptional() @IsString() kebeleId?: string;
}

export class SyncRecordDto {
  @ApiProperty() @IsString() @MinLength(1) clientUuid: string;
  @ApiProperty({ enum: ['CREATE', 'UPDATE', 'DELETE'] }) @IsIn(['CREATE', 'UPDATE', 'DELETE']) operation: 'CREATE' | 'UPDATE' | 'DELETE';
  @ApiPropertyOptional() @IsOptional() @IsString() farmerId?: string;
  @ApiProperty({ example: '2026-08-25 08:00:00' }) @IsString() clientUpdatedAt: string;
  @ApiProperty({ description: 'sha256(JSON.stringify(data)), optionally prefixed "sha256:"' }) @IsString() checksum: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) @IsObject() data: Record<string, any>;
}

export class SyncDemandLineDto {
  @ApiPropertyOptional() @IsOptional() @IsString() id?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() clientUuid?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() submissionId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() submissionClientUuid?: string;
  @ApiProperty({ example: 'NPS_B' }) @IsString() fertilizerType: string;
  @ApiProperty({ example: 2.5 }) @IsNumber() requestedQtl: number;
  @ApiPropertyOptional({ example: 2.0 }) @IsOptional() @IsNumber() recommendedQtl?: number;
}

export class SyncDemandSubmissionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() id?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() clientUuid?: string;
  @ApiProperty({ example: 'FARM-2026-00001' }) @IsString() farmerId: string;
  @ApiPropertyOptional({ example: '2026-MEHER' }) @IsOptional() @IsString() seasonId?: string;
  @ApiPropertyOptional({ example: 'SUBMITTED' }) @IsOptional() @IsString() status?: string;
  @ApiPropertyOptional({ example: 'Farmer requested supplementary Urea for irrigation plot' }) @IsOptional() @IsString() notes?: string;
  @ApiPropertyOptional({ type: [SyncDemandLineDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SyncDemandLineDto) lines?: SyncDemandLineDto[];
  @ApiPropertyOptional({ example: '2026-08-25 08:00:00' }) @IsOptional() @IsString() clientUpdatedAt?: string;
}

/** REQ-1.1-006 offline batch upload (supports legacy record array or full offline bundle). */
export class SyncFarmersDto {
  @ApiProperty({ example: 'DEV-DA-01' }) @IsString() @MinLength(1) deviceId: string;
  @ApiPropertyOptional({ type: [SyncRecordDto] }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => SyncRecordDto) records?: SyncRecordDto[];
  @ApiPropertyOptional() @IsOptional() @IsArray() farmers?: any[];
  @ApiPropertyOptional() @IsOptional() @IsArray() farms?: any[];
  @ApiPropertyOptional({ type: [SyncDemandSubmissionDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SyncDemandSubmissionDto) demandSubmissions?: SyncDemandSubmissionDto[];
  @ApiPropertyOptional({ type: [SyncDemandLineDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SyncDemandLineDto) demandLines?: SyncDemandLineDto[];
}

/** Multipart fields accompanying the uploaded "file". */
export class UploadDocumentDto {
  @ApiPropertyOptional({ enum: RULES.documentTypes, default: 'OTHER' }) @IsOptional() @IsString() docType?: string;
  @ApiProperty({ example: 'true', description: 'The farmer consents to storing and using this document (must be "true")' }) @IsOptional() @IsString() consent?: string;
  @ApiPropertyOptional({ example: 'FARMER-DOCS-2026-10', description: 'Version of the consent text read to the farmer (default: the current one)' })
  @IsOptional() @IsString() @MaxLength(40) consentTextVersion?: string;
  @ApiPropertyOptional({ example: 'PLOT-2026-04821', description: 'LAND_CERTIFICATE: the farm it belongs to (needed when the farmer has several)' })
  @IsOptional() @IsString() @MaxLength(20) farmId?: string;
}

export class RemoveDocumentDto {
  @ApiProperty({ example: 'Wrong photo taken' }) @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class WithdrawConsentDto {
  @ApiProperty({ example: 'Farmer asked to remove the photo and ID copies' }) @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class ChangeDecisionDto {
  @ApiProperty({ description: 'true: apply the registry value to the record; false: keep the record as it is' }) @IsBoolean() accept: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class RegistryRunQueryDto {
  @ApiPropertyOptional({ description: 'Only farmers in this unit and below (default: your area)' }) @IsOptional() @IsString() unitId?: string;
  @ApiPropertyOptional({ default: 200, maximum: 1000 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
}

export class ChangesQueryDto {
  @ApiPropertyOptional({ enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'SUPERSEDED'], default: 'PENDING' }) @IsOptional() @IsIn(['PENDING', 'ACCEPTED', 'REJECTED', 'SUPERSEDED']) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() unitId?: string;
}

export class UnitQueryDto {
  @ApiPropertyOptional({ description: 'Unit (default: your own, or the country for national roles)' }) @IsOptional() @IsString() unitId?: string;
}

export class ReconciliationExportQueryDto extends UnitQueryDto {
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'], default: 'csv' }) @IsOptional() @IsIn(['csv', 'xlsx']) format?: 'csv' | 'xlsx';
}

export class IssuesQueryDto extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() unitId?: string;
}

export class RecordFarmerRepaymentDto {
  @ApiProperty({ enum: ['CASH', 'TELEBIRR', 'BANK_TRANSFER'] })
  @IsIn(['CASH', 'TELEBIRR', 'BANK_TRANSFER'])
  paymentMethod: 'CASH' | 'TELEBIRR' | 'BANK_TRANSFER';

  @ApiProperty({ example: 4800 })
  @IsNumber()
  @Min(0.01)
  amountEtb: number;

  @ApiPropertyOptional({ example: 'TB-SIM-2026-849201' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  paymentReference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
