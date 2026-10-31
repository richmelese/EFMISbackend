import { ApiProperty, ApiPropertyOptional, IntersectionType } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PageQueryDto } from '../../../common/dto/pagination.dto';

/** "YYYY-MM-DD" or "YYYY-MM-DD HH:mm[:ss]" (the audit timestamp format). */
const STAMP_RULE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/;
const STAMP_MESSAGE = 'must be YYYY-MM-DD or YYYY-MM-DD HH:mm[:ss]';

export const AUDIT_SOURCES = ['API', 'MOBILE', 'USSD', 'SEED', 'SYSTEM'] as const;
export const AUDIT_EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

export class AuditFilterDto {
  @ApiPropertyOptional({ description: 'Actor user id (exact)' }) @IsOptional() @IsString() @MaxLength(40) userId?: string;
  @ApiPropertyOptional({ description: 'Actor name (contains)' }) @IsOptional() @IsString() @MaxLength(100) user?: string;
  @ApiPropertyOptional({ description: 'Action, or several separated by commas', example: 'USER_CREATED,USER_ROLE_CHANGED' })
  @IsOptional() @IsString() @MaxLength(600) action?: string;
  @ApiPropertyOptional({ description: 'Target record id (exact)' }) @IsOptional() @IsString() @MaxLength(200) target?: string;
  @ApiPropertyOptional({ description: 'Actor role' }) @IsOptional() @IsString() @MaxLength(60) role?: string;
  @ApiPropertyOptional({ description: 'Unit the action happened in' }) @IsOptional() @IsString() @MaxLength(40) unitId?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'], default: 'true', description: 'Include the units below unitId' })
  @IsOptional() @IsIn(['true', 'false']) includeSubunits?: string;
  @ApiPropertyOptional({ enum: AUDIT_SOURCES }) @IsOptional() @IsIn(AUDIT_SOURCES) source?: string;
  @ApiPropertyOptional({ description: 'From (inclusive)', example: '2026-10-01' }) @IsOptional() @Matches(STAMP_RULE, { message: `from ${STAMP_MESSAGE}` }) from?: string;
  @ApiPropertyOptional({ description: 'To (inclusive; a date alone means the whole day)', example: '2026-10-31' })
  @IsOptional() @Matches(STAMP_RULE, { message: `to ${STAMP_MESSAGE}` }) to?: string;
  @ApiPropertyOptional({ description: 'Free text: action, target, actor name' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class AuditQueryDto extends IntersectionType(AuditFilterDto, PageQueryDto) {}

export class AuditExportQueryDto extends AuditFilterDto {
  @ApiPropertyOptional({ enum: AUDIT_EXPORT_FORMATS, default: 'csv' }) @IsOptional() @IsIn(AUDIT_EXPORT_FORMATS) format?: AuditExportFormat;
}

export class AuditDashboardQueryDto {
  @ApiPropertyOptional({ description: 'From (inclusive); default 30 days ago', example: '2026-10-01' })
  @IsOptional() @Matches(STAMP_RULE, { message: `from ${STAMP_MESSAGE}` }) from?: string;
  @ApiPropertyOptional({ description: 'To (inclusive); default today', example: '2026-10-31' })
  @IsOptional() @Matches(STAMP_RULE, { message: `to ${STAMP_MESSAGE}` }) to?: string;
}

export class AuditEntryDto {
  @ApiProperty({ example: 'AUD-89412' }) id: string;
  @ApiProperty({ example: '2026-10-31 09:15:02' }) timestamp: string;
  @ApiProperty({ nullable: true, type: String }) userId: string | null;
  @ApiProperty({ description: 'Actor name' }) user: string;
  @ApiProperty({ nullable: true, type: String }) role: string | null;
  @ApiProperty({ example: 'USER_ROLE_CHANGED' }) action: string;
  @ApiProperty({ nullable: true, type: String }) target: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Unit the action happened in' }) unitId: string | null;
  @ApiProperty({ nullable: true, type: String }) unitName: string | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true, description: 'Changed fields before the change' })
  oldValues: Record<string, unknown> | null;
  @ApiProperty({ nullable: true, type: 'object', additionalProperties: true, description: 'Changed fields after the change' })
  newValues: Record<string, unknown> | null;
  @ApiProperty({ nullable: true, description: 'Other context (reason, counts, …)' }) details: unknown;
  @ApiProperty({ enum: AUDIT_SOURCES }) source: string;
  @ApiProperty({ nullable: true, type: String }) ip: string | null;
  @ApiProperty({ example: 'sha256:…' }) hash: string;
}

export class AuditPageDto {
  @ApiProperty({ type: [AuditEntryDto] }) items: AuditEntryDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
}

export class ChainVerificationDto {
  @ApiProperty() valid: boolean;
  @ApiProperty() entries: number;
  @ApiPropertyOptional({ description: 'Hash of the last entry (when valid)' }) headHash?: string;
  @ApiPropertyOptional({ description: 'First entry whose link is broken (when invalid)' }) brokenAt?: string;
  @ApiPropertyOptional() reason?: string;
}

export class AuditCountDto {
  @ApiProperty() key: string;
  @ApiProperty() count: number;
}

export class AuditDayDto {
  @ApiProperty({ example: '2026-10-31' }) day: string;
  @ApiProperty() total: number;
  @ApiProperty() privileged: number;
  @ApiProperty() failedSignIns: number;
}

export class FailedSignInAccountDto {
  @ApiProperty({ description: 'User id, or the e-mail / phone typed when no account matched' }) account: string;
  @ApiProperty() name: string;
  @ApiProperty() count: number;
  @ApiProperty() lastAt: string;
}

export class AuditTotalsDto {
  @ApiProperty() entries: number;
  @ApiProperty({ description: 'Distinct actors' }) users: number;
  @ApiProperty({ description: 'User, role, permission, unit and configuration changes' }) privileged: number;
  @ApiProperty() failedSignIns: number;
  @ApiProperty() exports: number;
}

export class AuditDashboardDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: AuditTotalsDto }) totals: AuditTotalsDto;
  @ApiProperty({ type: [AuditDayDto] }) byDay: AuditDayDto[];
  @ApiProperty({ type: [AuditCountDto], description: 'Most frequent actions (top 12)' }) byAction: AuditCountDto[];
  @ApiProperty({ type: [AuditEntryDto], description: 'Latest privileged actions (10)' }) recentPrivileged: AuditEntryDto[];
  @ApiProperty({ type: [FailedSignInAccountDto], description: 'Accounts with the most failed sign-ins (10)' }) failedSignInAccounts: FailedSignInAccountDto[];
}
