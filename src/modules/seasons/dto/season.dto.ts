import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { SEASON_STATUSES, SEASON_TYPES, SeasonPhase, SeasonStatus, SeasonType } from '../season-calendar';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SeasonDto {
  @ApiProperty({ example: 'MEHER-2026' }) id: string;
  @ApiProperty({ example: 'Meher 2026' }) name: string;
  @ApiProperty({ enum: SEASON_TYPES }) type: SeasonType;
  @ApiProperty({ example: 2026 }) year: number;
  @ApiProperty({ example: '2026-06-01', format: 'date' }) startsOn: string;
  @ApiProperty({ example: '2026-12-31', format: 'date' }) endsOn: string;
  @ApiProperty({ example: '2026-12-31', format: 'date' }) collectionDeadline: string;
  @ApiPropertyOptional({ example: '2026-08-20', format: 'date', nullable: true, description: 'Fertilizer application period ends on (null on older seasons)' })
  applicationEndsOn: string | null;
  @ApiProperty({ example: '2026-08-20', format: 'date', description: 'System suggestion: start + 80 (Meher) / 90 (Belg) / 75 (Irrigation) days' })
  recommendedApplicationEndsOn: string;
  @ApiProperty({ enum: SEASON_STATUSES }) status: SeasonStatus;
  @ApiProperty({ description: 'The season new records default to' }) isCurrent: boolean;
  @ApiPropertyOptional({ nullable: true }) holdReason?: string | null;
  @ApiPropertyOptional({ nullable: true }) heldAt?: string | null;
  @ApiPropertyOptional({ nullable: true }) closedAt?: string | null;
  @ApiPropertyOptional({ description: 'Days elapsed since startsOn (live)' }) dayOfSeason?: number;
  @ApiPropertyOptional({ description: 'Days remaining until collectionDeadline (live)' }) daysToDeadline?: number;
  @ApiPropertyOptional({ description: 'Days remaining until endsOn (live)' }) daysToEnd?: number;
  @ApiPropertyOptional() phase?: SeasonPhase;
  @ApiPropertyOptional({ description: 'True when the season is PLANNING, not current, and has no linked demand/quota records' })
  canDelete?: boolean;
}

export class CreateSeasonDto {
  @ApiProperty({ enum: SEASON_TYPES }) @IsIn(SEASON_TYPES) type: SeasonType;
  @ApiProperty({ example: 2027 }) @Type(() => Number) @IsInt() @Min(2020) @Max(2100) year: number;
  @ApiPropertyOptional({ example: 'Belg 2027' }) @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) name?: string;
  @ApiPropertyOptional({ example: '2027-02-01' }) @IsOptional() @IsDateString() startsOn?: string;
  @ApiPropertyOptional({ example: '2027-05-31' }) @IsOptional() @IsDateString() endsOn?: string;
  @ApiPropertyOptional({ example: '2027-04-30' }) @IsOptional() @IsDateString() collectionDeadline?: string;
  @ApiPropertyOptional({ example: '2027-05-01', description: 'Defaults to the system suggestion for the season type' })
  @IsOptional() @IsDateString() applicationEndsOn?: string;
  @ApiPropertyOptional({ example: 'Create upcoming Belg 2027 planning season' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) justification?: string;
}

export class UpdateSeasonDto {
  @ApiPropertyOptional({ example: 'Meher 2026' }) @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) name?: string;
  @ApiPropertyOptional({ example: '2026-06-01' }) @IsOptional() @IsDateString() startsOn?: string;
  @ApiPropertyOptional({ example: '2026-12-31' }) @IsOptional() @IsDateString() endsOn?: string;
  @ApiPropertyOptional({ example: '2026-12-15' }) @IsOptional() @IsDateString() collectionDeadline?: string;
  @ApiPropertyOptional({ example: '2026-08-20', description: 'Omit to keep the current date' })
  @IsOptional() @IsDateString() applicationEndsOn?: string;
  @ApiProperty({ example: 'Extended deadline due to late onset of rainfall' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) justification: string;
}

export class ActivateSeasonDto {
  @ApiPropertyOptional({ default: false, description: 'Also mark the outgoing current season CLOSED' })
  @IsOptional() @IsBoolean() closePrevious?: boolean;
  @ApiProperty({ example: 'Opening Belg 2027 demand collection and planning' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) justification: string;
}

export class HoldSeasonDto {
  @ApiProperty({ example: 'Temporarily pausing demand submissions pending MoA deadline extension' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class SeasonActionDto {
  @ApiProperty({ example: 'Closing completed season after distribution' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(500) justification: string;
}
