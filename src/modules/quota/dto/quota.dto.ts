import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNumber, IsOptional, IsPositive, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { RULES } from '../../../common/constants/rules';
import { SignatureDto } from '../../../common/dto/signature.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

// ---------------- Provisional quota engine (REQ-1.4-001) ----------------
export class QuotaWeightsDto {
  @ApiProperty({ example: 60 }) @IsNumber() @Min(0) @Max(100) historical: number;
  @ApiProperty({ example: 25 }) @IsNumber() @Min(0) @Max(100) soilIndex: number;
  @ApiProperty({ example: 15 }) @IsNumber() @Min(0) @Max(100) arrearsPenalty: number;
}

export class UpdateQuotaWeightsDto extends QuotaWeightsDto {
  @ApiProperty({ example: 'FTWG resolution 2026/14' }) @IsString() @MinLength(5) justification: string;
}

export class CreateQuotaRunDto {
  @ApiPropertyOptional({ type: QuotaWeightsDto }) @IsOptional() @ValidateNested() @Type(() => QuotaWeightsDto) weights?: QuotaWeightsDto;
  @ApiPropertyOptional({ example: 2350000 }) @IsOptional() @IsNumber() @IsPositive() totalMT?: number;
  @ApiPropertyOptional({ example: 'Meher 2026' }) @IsOptional() @IsString() season?: string;
  @ApiPropertyOptional({ example: 'Meher baseline' }) @IsOptional() @IsString() label?: string;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() scenario?: boolean;
}

// ---------------- Adjustment requests (REQ-1.4-002) ----------------
export class EvidenceDto {
  @ApiProperty() @IsString() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() url?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() documentId?: string;
}

export class CreateAdjustmentRequestDto {
  @ApiProperty({ enum: ['INCREASE', 'DECREASE'] }) @IsIn(['INCREASE', 'DECREASE']) direction: 'INCREASE' | 'DECREASE';
  @ApiProperty({ example: 12000 }) @IsNumber() @IsPositive() amountMT: number;
  @ApiProperty({ enum: RULES.adjustmentJustificationTypes }) @IsIn(RULES.adjustmentJustificationTypes) justificationType: string;
  @ApiProperty({ minLength: 10 })
  @Transform(trim) @IsString() @MinLength(10, { message: 'Justification is required for any adjustment request' }) justification: string;
  @ApiPropertyOptional({ type: [EvidenceDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => EvidenceDto) evidence?: EvidenceDto[];
}

export class AdjustmentDecisionDto extends SignatureDto {
  @ApiProperty({ enum: ['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'] }) @IsIn(['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';
  @ApiPropertyOptional({ example: 8000 }) @IsOptional() @IsNumber() @Min(0) decisionMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() comments?: string;
}

export class AppealDto {
  @ApiProperty({ minLength: 10 }) @IsString() @MinLength(10) reason: string;
}

// ---------------- Virtual Quota Meetings (REQ-1.4-003) ----------------
export class CreateQuotaMeetingDto {
  @ApiProperty({ example: 'Meher 2026' }) @IsString() season: string;
  @ApiProperty({ example: 'Meher 2026 Virtual Quota Allocation Meeting' }) @IsString() @MinLength(5) title: string;
  @ApiProperty({ example: 'Review regional provisional quotas, evaluate adjustment requests, and finalize regional shares.' })
  @Transform(({ value }) => Array.isArray(value) ? value.join('\n') : String(value ?? ''))
  @IsString()
  @MinLength(5)
  agenda: string;
  @ApiPropertyOptional({ example: '2026-08-15T09:00:00.000Z' }) @IsOptional() @IsString() scheduledAt?: string;
  @ApiPropertyOptional({ example: 'https://teams.microsoft.com/l/meetup-join/...' }) @IsOptional() @IsString() meetingUrl?: string;
  @ApiPropertyOptional() @IsOptional() targetAttendees?: any;
  @ApiPropertyOptional({ enum: ['ALL', 'BILATERAL'] }) @IsOptional() @IsString() scope?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() targetRegionId?: string;
}

export class UpdateQuotaMeetingDto {
  @ApiPropertyOptional({ example: 'Meher 2026' }) @IsOptional() @IsString() season?: string;
  @ApiPropertyOptional({ example: 'Updated title' }) @IsOptional() @IsString() @MinLength(5) title?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => Array.isArray(value) ? value.join('\n') : (value ? String(value) : undefined))
  @IsString()
  agenda?: string;
  @ApiPropertyOptional({ example: '2026-08-15T09:00:00.000Z' }) @IsOptional() @IsString() scheduledAt?: string;
  @ApiPropertyOptional({ example: 'https://teams.microsoft.com/l/meetup-join/...' }) @IsOptional() @IsString() meetingUrl?: string;
  @ApiPropertyOptional() @IsOptional() targetAttendees?: any;
}

export class CreateMeetingPollDto {
  @ApiProperty({ example: 'Do we adopt the proposed delivery phasing?' }) @Transform(trim) @IsString() @MinLength(3) question: string;
  @ApiProperty({ example: ['Yes', 'No', 'Abstain'] })
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10)
  @Transform(({ value }) => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v.trim() : v)) : value))
  @IsString({ each: true }) @MinLength(1, { each: true })
  options: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() multiple?: boolean;
}

export class UpdateMeetingPollDto {
  @ApiPropertyOptional({ enum: ['OPEN', 'CLOSED'] }) @IsOptional() @IsIn(['OPEN', 'CLOSED']) status?: 'OPEN' | 'CLOSED';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(3) question?: string;
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @IsString({ each: true }) options?: string[];
}

export class VoteMeetingPollDto {
  @ApiProperty({ example: ['opt-1'] }) @IsArray() @ArrayMinSize(1) @IsString({ each: true }) optionIds: string[];
}

export class ToggleAttendeeAttendanceDto {
  @ApiPropertyOptional() @IsOptional() @IsString() userId?: string;
  @ApiProperty() @IsString() name: string;
  @ApiProperty() @IsString() role: string;
  @ApiPropertyOptional() @IsOptional() @IsString() regionId?: string;
  @ApiProperty() @IsBoolean() present: boolean;
}

export class AgreedAdjustmentItemDto {
  @ApiPropertyOptional({ example: 'QAR-1234' }) @IsOptional() @IsString() requestId?: string;
  @ApiProperty({ example: 'REG-AMHARA' }) @IsString() regionId: string;
  @ApiPropertyOptional({ example: 12000 }) @IsOptional() agreedMT?: number;
  @ApiPropertyOptional({ example: 12000 }) @IsOptional() deltaMT?: number;
  @ApiPropertyOptional({ example: 'Agreed based on new irrigation project in Kobo' }) @IsOptional() @IsString() note?: string;
  @ApiPropertyOptional({ example: 'Agreed based on new irrigation project in Kobo' }) @IsOptional() @IsString() notes?: string;
}

export class ConcludeQuotaMeetingDto {
  @ApiPropertyOptional({ type: [AgreedAdjustmentItemDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AgreedAdjustmentItemDto) agreedAdjustments?: AgreedAdjustmentItemDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() minutes?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() summaryNotes?: string;
  @ApiPropertyOptional() @IsOptional() signature?: any;
}

// ---------------- Allocations (REQ-1.4-004/005/007/008) ----------------
export class CreateChildAllocationDto {
  @ApiProperty({ example: 'KEB-02' }) @IsString() unitId: string;
  @ApiProperty({ example: 'Dungugi Boro Kebele' }) @IsString() @MinLength(2) recipientName: string;
  @ApiPropertyOptional() @IsOptional() @IsString() recipientNameAm?: string;
  @ApiProperty({ example: 900 }) @IsNumber() @Min(0) npsbMT: number;
  @ApiProperty({ example: 600 }) @IsNumber() @Min(0) ureaMT: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsNumber() @Min(0) otherMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() allocationSource?: string;
  @ApiPropertyOptional({ example: 'Sep 10 - Sep 25' }) @IsOptional() @IsString() deliveryWindow?: string;
  @ApiPropertyOptional({ description: 'Required when deviating >10% from the recommendation' }) @IsOptional() @IsString() justification?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notes?: string;
  @ApiPropertyOptional({ example: 5, description: 'Approval deadline in days from creation (default 5)' }) @IsOptional() @IsNumber() @Min(1) @Max(60) deadlineDays?: number;
}

export class BulkCreateChildAllocationsDto {
  @ApiProperty({ type: [CreateChildAllocationDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateChildAllocationDto)
  items: CreateChildAllocationDto[];
}

export const DELIVERY_STATUSES = ['Planned', 'Scheduled Dispatch', 'In Transit', 'Delivered', 'Partially Delivered'];

export class DeliveryUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) receivedMT?: number;
  @ApiPropertyOptional({ enum: DELIVERY_STATUSES }) @IsOptional() @IsIn(DELIVERY_STATUSES) status?: string;
}

// ---------------- Amendments (REQ-1.4-009) ----------------
export class ProposedStateDto {
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) npsbMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) ureaMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) otherMT?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() deliveryWindow?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() recipientName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() allocationSource?: string;
}

export class AmendmentEvidenceDto {
  @ApiProperty() @IsString() name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() url?: string;
}

export class CreateAmendmentDto {
  @ApiProperty({ enum: RULES.amendmentTypes }) @IsIn(RULES.amendmentTypes) type: string;
  @ApiProperty({ type: ProposedStateDto }) @ValidateNested() @Type(() => ProposedStateDto) proposed: ProposedStateDto;
  @ApiProperty({ minLength: 10 })
  @Transform(trim) @IsString() @MinLength(10, { message: 'Justification is mandatory for all amendments' }) justification: string;
  @ApiPropertyOptional({ type: [AmendmentEvidenceDto] }) @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AmendmentEvidenceDto) evidence?: AmendmentEvidenceDto[];
}

export class AmendmentDecisionDto extends SignatureDto {
  @ApiProperty() @IsBoolean() approve: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() comments?: string;
}

// ---------------- Letters (REQ-1.4-006) ----------------
export class CreateLettersDto extends SignatureDto {
  @ApiPropertyOptional({ example: ['REG-OROMIA'] }) @IsOptional() @IsArray() @IsString({ each: true }) regionIds?: string[];
  @ApiPropertyOptional({ example: 'QR-2026-0001' }) @IsOptional() @IsString() runId?: string;
}

export class SignLetterDto extends SignatureDto {}

// ---------------- Procurement requests (REQ-1.4-010) ----------------
export class CreateProcurementRequestDto extends SignatureDto {
  @ApiPropertyOptional({ enum: ['URGENT', 'STANDARD', 'SCHEDULED'], default: 'STANDARD' }) @IsOptional() @IsIn(['URGENT', 'STANDARD', 'SCHEDULED']) priority?: string;
  @ApiPropertyOptional({ enum: ['OPEN_BID', 'SHORTLIST', 'G2G'], default: 'OPEN_BID' }) @IsOptional() @IsIn(['OPEN_BID', 'SHORTLIST', 'G2G']) modality?: string;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() override?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() overrideReason?: string;
}

export const PO_STATUSES = [
  'TRANSMITTED',
  'SENT',
  'RECEIVED',
  'ACKNOWLEDGED',
  'PROCESSING',
  'CLARIFICATION_REQUESTED',
  'TENDER_INITIATED',
  'VESSEL_ALLOCATED'
];

export class ProcurementStatusDto {
  @ApiProperty({ enum: PO_STATUSES }) @IsIn(PO_STATUSES) status: string;
  @ApiPropertyOptional() @IsOptional() @IsString() note?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() notes?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tenderReference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() vesselName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() etaMojo?: string;
}

export class AcknowledgePoDto {
  @ApiPropertyOptional({ example: 'EABC/ICB/2026/001' })
  @IsOptional()
  @IsString()
  tenderReference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

// ---------------- PC → farmer allocation ----------------
export class FarmerAllocationItemDto {
  @ApiProperty() @IsString() farmerId: string;
  @ApiProperty({ example: 12.5, description: 'Quintals' }) @IsNumber() @Min(0) npsbQtl: number;
  @ApiProperty({ example: 8 }) @IsNumber() @Min(0) ureaQtl: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) otherQtl?: number;
  @ApiPropertyOptional({ description: 'Required when the amount differs from the proposal' }) @IsOptional() @IsString() reason?: string;
}

export class SaveFarmerAllocationsDto {
  @ApiProperty({ type: [FarmerAllocationItemDto] }) @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => FarmerAllocationItemDto) items: FarmerAllocationItemDto[];
}

export class HandoverFarmerDto {
  @ApiProperty({ enum: ['CASH', 'TELEBIRR', 'BANK_CREDIT'] })
  @IsIn(['CASH', 'TELEBIRR', 'BANK_CREDIT'])
  paymentMethod: 'CASH' | 'TELEBIRR' | 'BANK_CREDIT';

  @ApiPropertyOptional({ example: 'TB-SIM-2026-849201', description: 'Auto-generated if omitted' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  paymentReference?: string;

  @ApiPropertyOptional({ default: false, description: 'Also settle existing credit arrears in this Cash/TeleBirr payment' })
  @IsOptional()
  @IsBoolean()
  settleArrears?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
