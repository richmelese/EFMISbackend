import { Global, Module, Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { RegistryConfig } from '../../config/configuration';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { ExternalService } from './external.service';
import { HttpAti, HttpFayda, HttpNrlais, RegistryClient } from './connectors/http';
import { SimulatedAti, SimulatedFayda, SimulatedNrlais } from './connectors/simulated';
import { ATI_CONNECTOR, AtiConnector, FAYDA_CONNECTOR, FaydaConnector, NRLAIS_CONNECTOR, NrlaisConnector } from './connectors/types';

/** A registry connector: the HTTP client when the registry's API URL is configured, otherwise the simulated one. */
const registry = <T>(token: symbol, key: 'fayda' | 'nrlais' | 'ati', http: (c: RegistryClient) => T, sim: (outage: () => boolean) => T): Provider => ({
  provide: token,
  inject: [ConfigService],
  useFactory: (config: ConfigService) => {
    const r = config.get<RegistryConfig>(`registries.${key}`)!;
    return r.url ? http(new RegistryClient(key.toUpperCase(), r)) : sim(() => r.simulateOutage);
  }
});

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([NsisSoilProfile])],
  providers: [
    ExternalService,
    registry<FaydaConnector>(FAYDA_CONNECTOR, 'fayda', c => new HttpFayda(c), o => new SimulatedFayda(o)),
    registry<NrlaisConnector>(NRLAIS_CONNECTOR, 'nrlais', c => new HttpNrlais(c), o => new SimulatedNrlais(o)),
    registry<AtiConnector>(ATI_CONNECTOR, 'ati', c => new HttpAti(c), o => new SimulatedAti(o))
  ],
  exports: [ExternalService, FAYDA_CONNECTOR, NRLAIS_CONNECTOR, ATI_CONNECTOR]
})
export class ExternalModule {}
