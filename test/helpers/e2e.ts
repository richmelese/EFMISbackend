import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AddressInfo } from 'net';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/main';
import { DEMO_PASSWORD, SeedService } from '../../src/database/seeds/seed.service';
import { StorageService } from '../../src/modules/storage/storage.service';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export const SEED_USERS = {
  ADMIN: 'admin@efmis.gov.et',
  MOA: 'admin.moa@efmis.gov.et',
  OROMIA_REGION: 'boa.oromia@efmis.gov.et',
  AMHARA_REGION: 'boa.amhara@efmis.gov.et',
  OROMIA_EXPERT: 'expert.oromia@efmis.gov.et',
  AMHARA_EXPERT: 'expert.amhara@efmis.gov.et',
  EAST_SHEWA_ZONE: 'zone.eshewa@efmis.gov.et',
  ADAMA_WOREDA: 'woreda.adama@efmis.gov.et',
  LUME_WOREDA: 'woreda.lume@efmis.gov.et',
  WONJI_KEBELE: 'kebele.wonji@efmis.gov.et',
  KOKA_KEBELE: 'kebele.koka@efmis.gov.et',
  DA_WONJI: 'da.bekele@efmis.gov.et',
  DA_KOKA: 'da.derese@efmis.gov.et'
} as const;

export interface TestApi {
  app: NestExpressApplication;
  http: any;
  baseUrl?: string;
  call: (method: Method, url: string, token?: string) => request.Test;
  loginAs: (role: string) => Promise<string>;
  loginAsUser: (email: string) => Promise<string>;
  close: () => Promise<void>;
}

export async function startTestApi({ listen = false, seed = true }: { listen?: boolean; seed?: boolean } = {}): Promise<TestApi> {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = configureApp(mod.createNestApplication<NestExpressApplication>());
  if (listen) await app.listen(0);
  else await app.init();
  const http = app.getHttpServer();
  const baseUrl = listen ? `http://127.0.0.1:${(http.address() as AddressInfo).port}` : undefined;
  if (seed) {
    const seeder = app.get(SeedService);
    await app.get(StorageService).emptyTestBuckets();
    await seeder.reset();
    await seeder.seed({ includeLegacyDemoFarmers: true });
  }
  const call = (method: Method, url: string, token?: string) => {
    const r = request(http)[method](`/api${url}`);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  const tokenFrom = (r: request.Response, who: string) => {
    if (r.status !== 200) throw new Error(`Login as ${who} failed: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.token as string;
  };
  return {
    app,
    http,
    baseUrl,
    call,
    loginAs: async role => tokenFrom(await call('post', '/auth/demo-login').send({ role }), role),
    loginAsUser: async email => {
      const r = await call('post', '/auth/login').send({ email, password: DEMO_PASSWORD });
      if (r.body?.mfaRequired) return tokenFrom(await call('post', '/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, otp: r.body.devOtp }), email);
      return tokenFrom(r, email);
    },
    close: () => app.close()
  };
}
