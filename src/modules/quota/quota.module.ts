import { Module } from '@nestjs/common';
import { NationalModule } from '../national/national.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FarmerAllocation, PurchaseOrder, QuotaAdjustmentRequest, QuotaAllocation, QuotaAmendment, QuotaLetter, QuotaMeeting, QuotaRun } from './entities/quota.entities';
import { DemandDocument } from '../national/entities/demand-document.entities';
import { DemandTotal } from '../aggregation/entities/demand-total.entity';
import { FertilizerType } from '../admin-units/entities/fertilizer-type.entity';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { Region } from '../admin-units/entities/region.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { FarmerPayment } from '../farmers/entities/farmer-payment.entity';
import { OutboxMessage } from '../outbox/entities/outbox-message.entity';
import { QuotaEngineService } from './quota-engine.service';
import { QuotaRunsService } from './quota-runs.service';
import { QuotaService } from './quota.service';
import { QuotaLettersService } from './quota-letters.service';
import { LiveKitModule } from '../livekit/livekit.module';
import { User } from '../users/entities/user.entity';
import { PcFarmerAllocationService } from './pc-farmer-allocation.service';
import { QuotaController } from './quota.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      QuotaRun,
      QuotaAdjustmentRequest,
      QuotaAllocation,
      FarmerAllocation,
      QuotaAmendment,
      QuotaLetter,
      PurchaseOrder,
      QuotaMeeting,
      DemandDocument,
      DemandTotal,
      FertilizerType,
      NsisSoilProfile,
      Region,
      Farmer,
      FarmerPayment,
      OutboxMessage,
      User
    ]),
    NationalModule,
    LiveKitModule
  ],
  controllers: [QuotaController],
  providers: [QuotaEngineService, QuotaRunsService, QuotaService, QuotaLettersService, PcFarmerAllocationService],
  exports: [QuotaService, QuotaEngineService, QuotaRunsService]
})
export class QuotaModule {}
