import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UssdSession } from './entities/ussd-session.entity';
import { QuotaAllocation } from '../quota/entities/quota.entities';
import { Vessel } from '../integrations/entities/integration.entities';
import { InventoryBalance, Warehouse } from '../logistics/warehouses/entities/warehouse.entities';
import { UssdService } from './ussd.service';
import { UssdController } from './ussd.controller';

@Module({
  imports: [TypeOrmModule.forFeature([UssdSession, QuotaAllocation, Vessel, Warehouse, InventoryBalance])],
  controllers: [UssdController],
  providers: [UssdService]
})
export class UssdModule {}
