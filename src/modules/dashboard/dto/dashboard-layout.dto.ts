import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsNumber, IsString, ValidateNested } from 'class-validator';

export class DashboardWidgetDto {
  @ApiProperty({ example: 'national' }) @IsString() id: string;
  @ApiProperty({ example: 'National Demand & Imports' }) @IsString() title: string;
  @ApiProperty({ example: true }) @IsBoolean() visible: boolean;
  @ApiProperty({ example: 0 }) @IsNumber() order: number;
}

export class SaveDashboardLayoutDto {
  @ApiProperty({ type: [DashboardWidgetDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DashboardWidgetDto)
  widgets: DashboardWidgetDto[];
}
