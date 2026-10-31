import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RealtimeGateway } from './realtime.gateway';
import { RealtimeService } from './realtime.service';

/** Socket.IO gateway (/realtime) + publisher used by every logistics module. Global. */
@Global()
@Module({
  providers: [RealtimeService, RealtimeGateway],
  exports: [RealtimeService]
})
export class RealtimeModule {}
