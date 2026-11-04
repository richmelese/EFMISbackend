import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Geofence, GeofenceEvent, GeofenceState, Route, RouteMilestone, TrackingEvent, TripMilestone } from './entities/routing.entities';
import { RouteEstimatorService } from './route-estimator.service';
import { GeofencesController, RoutesController, RoutingTripsController } from './routing.controller';
import { RoutingService } from './routing.service';
import { TrackingProcessorService } from './tracking-processor.service';

@Module({
  imports: [TypeOrmModule.forFeature([Route, RouteMilestone, TripMilestone, Geofence, GeofenceState, GeofenceEvent, TrackingEvent])],
  controllers: [RoutesController, GeofencesController, RoutingTripsController],
  providers: [RouteEstimatorService, TrackingProcessorService, RoutingService],
  exports: [RoutingService]
})
export class RoutingModule {}
