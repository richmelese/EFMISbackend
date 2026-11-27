import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FertilizerType } from '../admin-units/entities/fertilizer-type.entity';
import { AgronomyController } from './agronomy.controller';
import { AgronomyService } from './agronomy.service';
import { Crop } from './entities/crop.entity';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([Crop, FertilizerType])],
  controllers: [AgronomyController],
  providers: [AgronomyService],
  exports: [AgronomyService]
})
export class AgronomyModule {}
