import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DailySummaryDate, DailySummaryRecord, DispatchWaybill, LotUnion, ReportRegion, UnionDailyLoad, VesselLot } from './entities/report.entities';
import { ReportsService } from './reports.service';
import { ReportsController } from './reports.controller';
import { SeasonReportsService } from './season-reports.service';

@Module({
  imports: [TypeOrmModule.forFeature([DailySummaryDate, DailySummaryRecord, ReportRegion, VesselLot, LotUnion, UnionDailyLoad, DispatchWaybill])],
  controllers: [ReportsController],
  providers: [ReportsService, SeasonReportsService]
})
export class ReportsModule {}
