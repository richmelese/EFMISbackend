import { Module } from '@nestjs/common';
import { LogisticsStaffController } from './logistics-staff.controller';
import { LogisticsStaffService } from './logistics-staff.service';

@Module({
  controllers: [LogisticsStaffController],
  providers: [LogisticsStaffService]
})
export class LogisticsStaffModule {}
