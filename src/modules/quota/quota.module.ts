import { Module } from '@nestjs/common';
import { NationalModule } from '../national/national.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PurchaseOrder, QuotaAdjustmentRequest, QuotaAllocation, QuotaAmendment, QuotaLetter, QuotaMeeting, QuotaRun } from './entities/quota.entities';
import { DemandDocument } from '../national/entities/demand-document.entities';
import { DemandTotal } from '../aggregation/entities/demand-total.entity';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { Region } from '../admin-units/entities/region.entity';
import { OutboxMessage } from '../outbox/entities/outbox-message.entity';
import { QuotaEngineService } from './quota-engine.service';
import { QuotaRunsService } from './quota-runs.service';
import { QuotaService } from './quota.service';
import { QuotaLettersService } from './quota-letters.service';
import { LiveKitModule } from '../livekit/livekit.module';
import { User } from '../users/entities/user.entity';
import { QuotaController } from './quota.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      QuotaRun,
      QuotaAdjustmentRequest,
      QuotaAllocation,
      QuotaAmendment,
      QuotaLetter,
      PurchaseOrder,
      QuotaMeeting,
      DemandDocument,
      DemandTotal,
      NsisSoilProfile,
      Region,
      OutboxMessage,
      User
    ]),
    NationalModule,
    LiveKitModule
  ],
  controllers: [QuotaController],
  providers: [QuotaEngineService, QuotaRunsService, QuotaService, QuotaLettersService],
  exports: [QuotaService, QuotaEngineService, QuotaRunsService]
})
export class QuotaModule {}
