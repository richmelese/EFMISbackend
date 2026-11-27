import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminUnit } from './entities/admin-unit.entity';
import { AdminUnitBoundary } from './entities/admin-unit-boundary.entity';
import { Region } from './entities/region.entity';
import { Zone } from './entities/zone.entity';
import { Woreda } from './entities/woreda.entity';
import { Kebele } from './entities/kebele.entity';
import { FertilizerType } from './entities/fertilizer-type.entity';
import { NsisSoilProfile } from './entities/nsis-soil-profile.entity';
import { AdminUnitsController } from './admin-units.controller';
import { AdminUnitsService } from './admin-units.service';
import { HierarchyService } from './hierarchy.service';
import { UnitManagementService } from './unit-management.service';
import { UnitBoundariesService } from './unit-boundaries.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AdminUnit, AdminUnitBoundary, Region, Zone, Woreda, Kebele, FertilizerType, NsisSoilProfile])],
  controllers: [AdminUnitsController],
  providers: [AdminUnitsService, HierarchyService, UnitManagementService, UnitBoundariesService],
  exports: [AdminUnitsService, HierarchyService, TypeOrmModule]
})
export class AdminUnitsModule {}
