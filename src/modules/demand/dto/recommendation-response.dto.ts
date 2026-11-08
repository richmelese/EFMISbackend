import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class FertilizerRecommendationItemDto {
  @ApiProperty({ example: 'UREA', description: 'Fertilizer type code' })
  fertilizerType: string;

  @ApiProperty({ example: 1.2, description: 'Agronomic application rate per hectare in quintals (qtl/ha)' })
  ratePerHaQtl: number;

  @ApiProperty({ example: 3.0, description: 'Calculated recommended quantity in quintals based on farm holding size' })
  recommendedQtl: number;
}

export class AgronomicRecommendationDto {
  @ApiProperty({ example: 'FARM-2026-04821', description: 'Farmer identifier' })
  farmerId: string;

  @ApiProperty({ example: 2.5, description: 'Total cultivated farm holding size in hectares' })
  totalFarmSizeHa: number;

  @ApiProperty({ example: 2.5, description: 'Total verified farm size in hectares (NRLAIS verified plots)' })
  verifiedFarmSizeHa: number;

  @ApiProperty({ example: 2, description: 'Number of active farm plots' })
  activeFarmPlotsCount: number;

  @ApiProperty({ example: false, description: 'Whether any active plot has unverified or pending land certificate' })
  hasUnverifiedLand: boolean;

  @ApiProperty({ example: 'REG-OROMIA', description: 'Region ID of the farmer' })
  regionId: string;

  @ApiProperty({
    example: { NPS_B: 1.0, UREA: 1.2, DAP: 1.0, NPK_ZN: 1.0 },
    description: 'Application rates per hectare (qtl/ha) by fertilizer type'
  })
  rates: Record<string, number>;

  @ApiProperty({
    type: [FertilizerRecommendationItemDto],
    description: 'Computed recommendation breakdown per fertilizer type'
  })
  recommendations: FertilizerRecommendationItemDto[];

  @ApiPropertyOptional({ example: 'Teff', description: 'Target seasonal crop used for calibration' })
  crop?: string;

  @ApiPropertyOptional({ example: 'MODERATE', description: 'Seasonal meteorological drought risk' })
  droughtRisk?: string;

  @ApiPropertyOptional({ example: -8, description: 'Seasonal rainfall anomaly percentage' })
  rainfallAnomalyPct?: number;

  @ApiPropertyOptional({
    example: ['Acidic soil detected (pH 5.4): prioritize NPSB and agricultural lime.'],
    description: 'Agronomic and meteorological advisories for DA and farmer guidance'
  })
  advisories?: string[];

  @ApiPropertyOptional({ example: 'NSIS_CACHE', description: 'Data source used for soil and weather resolution' })
  soilSource?: string;
}

