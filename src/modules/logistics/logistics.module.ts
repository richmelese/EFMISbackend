import { Module } from '@nestjs/common';
import { JobsModule } from './jobs/jobs.module';
import { RealtimeModule } from './realtime/realtime.module';
import { DriversModule } from './drivers/drivers.module';
import { FleetModule } from './fleet/fleet.module';
import { TrackingModule } from './tracking/tracking.module';
import { RoutingModule } from './routing/routing.module';
import { ShipmentsModule } from './shipments/shipments.module';
import { WarehousesModule } from './warehouses/warehouses.module';
import { LogisticsDashboardModule } from './dashboard/dashboard.module';
import { LogisticsStaffModule } from './staff/staff.module';

@Module({
  imports: [JobsModule, RealtimeModule, DriversModule, FleetModule, TrackingModule, RoutingModule, ShipmentsModule, WarehousesModule, LogisticsDashboardModule, LogisticsStaffModule]
})
export class LogisticsModule {}
