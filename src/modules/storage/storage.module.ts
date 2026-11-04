import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StorageRetention } from './entities/storage-retention.entity';
import { StorageService } from './storage.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([StorageRetention])],
  providers: [StorageService],
  exports: [StorageService]
})
export class StorageModule {}
