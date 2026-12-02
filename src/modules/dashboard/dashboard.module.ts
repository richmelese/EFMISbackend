import { Module } from '@nestjs/common';
import { NationalModule } from '../national/national.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { Season } from '../seasons/entities/season.entity';
import { Region } from '../admin-units/entities/region.entity';
import { DemandDocument } from '../national/entities/demand-document.entities';
import { PurchaseOrder, QuotaAdjustmentRequest, QuotaAllocation, QuotaAmendment, QuotaLetter } from '../quota/entities/quota.entities';
import { DashboardLayout } from './entities/dashboard-layout.entity';
import { FarmersModule } from '../farmers/farmers.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LogisticsDashboardModule } from '../logistics/dashboard/dashboard.module';
import { DashboardService } from './dashboard.service';
import { DaDashboardService } from './da-dashboard.service';
import { KebeleDashboardService } from './kebele-dashboard.service';
import { WoredaDashboardService } from './woreda-dashboard.service';
import { ZoneDashboardService } from './zone-dashboard.service';
import { RegionDashboardService } from './region-dashboard.service';
import { MoaDashboardService } from './moa-dashboard.service';
import { AdminUnitBoundary } from '../admin-units/entities/admin-unit-boundary.entity';
import { RegionalSubmission } from '../regional/entities/regional-submission.entity';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { DemandSubmission } from '../demand/entities/demand-submission.entity';
import { DemandPackage } from '../reviews/packages/entities/demand-package.entity';
import { DashboardController } from './dashboard.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Farmer, Farm, FarmerDemand, Season, DemandSubmission, DemandLine, DemandPackage, RegionalSubmission, Region, DemandDocument, QuotaAllocation, QuotaAmendment, QuotaLetter, QuotaAdjustmentRequest, PurchaseOrder, DashboardLayout, AdminUnitBoundary]),
    FarmersModule,
    NationalModule,
    IntegrationsModule,
    LogisticsDashboardModule
  ],
  controllers: [DashboardController],
  providers: [DashboardService, DaDashboardService, KebeleDashboardService, WoredaDashboardService, ZoneDashboardService, RegionDashboardService, MoaDashboardService]
})
export class DashboardModule {}
