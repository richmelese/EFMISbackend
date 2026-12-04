import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { PageQueryDto } from '../../../../common/dto/pagination.dto';
import { PASSWORD_MESSAGE, PASSWORD_RULE } from '../../../users/dto/user.dto';

const PHONE_RULE = /^0[79]\d{8}$/;

export class ListStaffQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Search name, email, phone' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() role?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() warehouseId?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'] }) @IsOptional() @IsIn(['true', 'false']) active?: string;
}

export class CreateStaffDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(160) name: string;
  @ApiProperty() @IsEmail() @MaxLength(160) email: string;
  @ApiPropertyOptional({ example: '0911223344' }) @IsOptional() @Matches(PHONE_RULE, { message: 'phone must be 09XXXXXXXX or 07XXXXXXXX' }) phone?: string;
  @ApiProperty({ enum: ['DISPATCHER', 'FLEET_MANAGER', 'WAREHOUSE_OPERATOR', 'DRIVER'] }) @IsString() role: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) title?: string;
  @ApiPropertyOptional({ description: 'Omit to generate a temporary password (returned once)' }) @IsOptional() @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE }) password?: string;
  @ApiPropertyOptional({ description: 'E-signature PIN (4-8 digits)' }) @IsOptional() @Matches(/^\d{4,8}$/, { message: 'pin must be 4-8 digits' }) pin?: string;
  @ApiPropertyOptional({ description: 'Required for WAREHOUSE_OPERATOR' }) @IsOptional() @IsUUID() warehouseId?: string;
  @ApiPropertyOptional({ description: 'DRIVER: link this login to an existing driver profile' }) @IsOptional() @IsUUID() driverId?: string;
}

export class UpdateStaffDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(3) @MaxLength(160) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(160) email?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(PHONE_RULE, { message: 'phone must be 09XXXXXXXX or 07XXXXXXXX' }) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() role?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() warehouseId?: string | null;
  @ApiPropertyOptional({ description: 'DRIVER: link (uuid) or unlink (null) a driver profile', nullable: true })
  @ValidateIf(o => o.driverId !== null && o.driverId !== undefined) @IsUUID() driverId?: string | null;
}
