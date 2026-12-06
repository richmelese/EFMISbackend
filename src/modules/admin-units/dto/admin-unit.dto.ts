import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ADMIN_UNIT_TYPES, AdminUnitType } from '../entities/admin-unit.entity';

export class AdminUnitDto {
  @ApiProperty({ example: 'WOR-OR-ADAMA' }) id: string;
  @ApiProperty({ enum: ADMIN_UNIT_TYPES }) type: AdminUnitType;
  @ApiProperty({ nullable: true, type: String }) code: string | null;
  @ApiProperty({ example: 'Adama' }) name: string;
  @ApiProperty({ nullable: true, type: String }) nameAm: string | null;
  @ApiProperty({ nullable: true, type: String }) nameOm: string | null;
  @ApiProperty({ nullable: true, type: String }) parentId: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) unionId?: string | null;
  @ApiProperty({ example: 'ET.REG_OROMIA.ZONE_OR_ESHEWA.WOR_OR_ADAMA' }) path: string;
  @ApiProperty() active: boolean;
}

export class AdminUnitDetailDto extends AdminUnitDto {
  @ApiProperty({ type: () => [AdminUnitDto], description: 'From the country down to the parent (breadcrumb)' })
  ancestors: AdminUnitDto[];

  @ApiProperty({ description: 'Number of direct children' })
  childCount: number;
}

export class AdminUnitTreeDto extends AdminUnitDto {
  @ApiProperty({ type: () => [AdminUnitTreeDto] })
  children: AdminUnitTreeDto[];
}

/** Unit id: letters, digits, '-' and '_' (it also becomes the unit's ltree label). */
const UNIT_ID_RULE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/;
/** Types created by hand; COUNTRY is the fixed root. */
export const CREATABLE_UNIT_TYPES = ADMIN_UNIT_TYPES.filter(t => t !== 'COUNTRY');
/** Types accepted by the CSV import (the cooperative and special administrative levels, REQ-1.7-001). */
export const IMPORTABLE_UNIT_TYPES = ['REGION', 'ZONE', 'WOREDA', 'KEBELE', 'UNION', 'PC', 'CITY_ADMIN', 'SPECIAL_WOREDA'] as const;

export class CreateAdminUnitDto {
  @ApiProperty({ enum: CREATABLE_UNIT_TYPES }) @IsIn(CREATABLE_UNIT_TYPES) type: AdminUnitType;
  @ApiProperty({ example: 'ZONE-OR-ESHEWA', description: 'Parent unit id' }) @IsString() @MaxLength(40) parentId: string;
  @ApiProperty({ example: 'Adama Farmers Union' }) @IsString() @MinLength(2) @MaxLength(160) name: string;
  @ApiPropertyOptional({ description: 'Unit id; generated from the type and code when omitted' })
  @IsOptional() @Matches(UNIT_ID_RULE, { message: 'id must be 2–40 characters: letters, digits, - and _' }) id?: string;
  @ApiPropertyOptional({ description: 'Official code, unique per unit type (regions: 2–4 letters)' }) @IsOptional() @IsString() @MaxLength(40) code?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) nameAm?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) nameOm?: string;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() @Min(0) @Max(100000) sort?: number;
  @ApiPropertyOptional({ description: 'Serving Union id (for PC units)' }) @IsOptional() @IsString() @MaxLength(40) unionId?: string;
  @ApiPropertyOptional({ description: 'PC unit ids linked to this Union (for UNION units)', type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) linkedPcIds?: string[];
}

export class UpdateAdminUnitDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?: string;
  @ApiPropertyOptional({ description: 'Send null to clear' }) @IsOptional() @IsString() @MaxLength(40) code?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) nameAm?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) nameOm?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) sort?: number;
  @ApiPropertyOptional({ description: 'Serving Union id (for PC units); send null to clear' }) @IsOptional() @IsString() @MaxLength(40) unionId?: string | null;
  @ApiPropertyOptional({ description: 'PC unit ids linked to this Union (for UNION units)', type: [String] })
  @IsOptional() @IsArray() @IsString({ each: true }) linkedPcIds?: string[];
}

export class MoveAdminUnitDto {
  @ApiProperty({ description: 'New parent unit id' }) @IsString() @MaxLength(40) parentId: string;
}

export class ImportAdminUnitsDto {
  @ApiPropertyOptional({ description: "'true' (default): validate and report only; 'false': apply when every row is valid" })
  @IsOptional() @IsIn(['true', 'false']) dryRun?: string;
}

export class ImportRowResultDto {
  @ApiProperty({ description: 'CSV line number (header = 1)' }) line: number;
  @ApiProperty({ enum: ['CREATE', 'UPDATE', 'UNCHANGED', 'ERROR'] }) action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'ERROR';
  @ApiPropertyOptional({ nullable: true, type: String }) id: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) type: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) name: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) message: string | null;
}

export class ImportResultDto {
  @ApiProperty() dryRun: boolean;
  @ApiProperty({ description: 'True when the rows were written (apply mode and no errors)' }) applied: boolean;
  @ApiProperty() created: number;
  @ApiProperty() updated: number;
  @ApiProperty() unchanged: number;
  @ApiProperty() errors: number;
  @ApiProperty({ type: () => [ImportRowResultDto] }) rows: ImportRowResultDto[];
}

export class DeactivateAdminUnitDto {
  @ApiProperty({ example: 'Merged into Adama Union' }) @IsString() @MinLength(3) @MaxLength(1000) reason: string;
}

export class UnitBoundaryDto {
  @ApiProperty({ example: 'REG-OROMIA', description: 'The unit the outline belongs to (the closest one at or above the user unit)' }) unitId: string;
  @ApiProperty({ example: 'Oromia Region' }) unitName: string;
  @ApiProperty({ type: [Number], example: [34.1, 3.5, 42.9, 10.4], description: '[minLng, minLat, maxLng, maxLat]' }) bbox: [number, number, number, number];
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'GeoJSON Polygon or MultiPolygon, coordinates [lng, lat]' }) geometry: Record<string, unknown>;
}

export class MyBoundaryDto {
  @ApiProperty({ type: () => UnitBoundaryDto, nullable: true, description: 'null for national roles and units with no outline' }) boundary: UnitBoundaryDto | null;
}
