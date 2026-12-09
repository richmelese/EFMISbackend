import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CropBody {
  @ApiPropertyOptional({ example: 'Teff' }) @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(160) nameAm?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(160) nameOm?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isLegume?: boolean;
  @ApiPropertyOptional({ example: 20, description: 'Percent of urea the next crop saves after this one (0-50)' }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(50) nitrogenCreditPct?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) sort?: number;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'number' }, example: { NPSB: 1, UREA: 0.8 } }) @IsOptional() @IsObject() rates?: Record<string, number>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'number' }, example: { UREA: 0.9 } }) @IsOptional() @IsObject() maxRates?: Record<string, number>;
}

export class FertilizerBody {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(160) name?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) unit?: string;
  @ApiPropertyOptional({ nullable: true, example: '#059669' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(12) color?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ nullable: true, example: 4800, description: 'Price per quintal in ETB' })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) priceEtbPerQtl?: number | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) sort?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class FertilizerCreateBody {
  @ApiProperty({ example: 'DAP' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,19}$/, { message: 'code must be 2-20 capital letters, digits or _' })
  code: string;

  @ApiProperty({ example: 'DAP (18-46-0)' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(160) name: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) unit?: string;
  @ApiPropertyOptional({ nullable: true, example: '#059669' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(12) color?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ nullable: true, example: 4900, description: 'Price per quintal in ETB' })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) priceEtbPerQtl?: number | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) sort?: number;
}
