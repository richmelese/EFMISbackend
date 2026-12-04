import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { SeedService, DEMO_PASSWORD } from '../src/database/seeds/seed.service';
import { StorageService } from '../src/modules/storage/storage.service';

const items = (body: any) => (Array.isArray(body) ? body : body.items);

describe('Logistics staff management (e2e)', () => {
  let app: NestExpressApplication;
  let http: any;
  const t: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'patch', url: string, token?: string) => {
    const r = request(http)[method](`/api${url}`);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  const login = async (email: string) => (await api('post', '/auth/login').send({ email, password: DEMO_PASSWORD }).expect(200)).body.token;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(mod.createNestApplication<NestExpressApplication>());
    await app.listen(0);
    http = app.getHttpServer();
    const seeder = app.get(SeedService);
    await app.get(StorageService).emptyTestBuckets();
    await seeder.reset();
    await seeder.seed({ includeLegacyDemoFarmers: true });
    t.MANAGER = await login('logistics.manager@eslse.gov.et');
    t.DISPATCHER = await login('dispatch@eslse.gov.et');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('only the logistics manager can open the staff API', async () => {
    await api('get', '/v1/logistics/staff', t.DISPATCHER).expect(403);
    const list = items((await api('get', '/v1/logistics/staff', t.MANAGER).expect(200)).body);
    expect(list.every((u: any) => ['DISPATCHER', 'FLEET_MANAGER', 'WAREHOUSE_OPERATOR', 'DRIVER'].includes(u.role))).toBe(true);
  });

  it('refuses to create or touch non-logistics roles (403)', async () => {
    await api('post', '/v1/logistics/staff', t.MANAGER).send({ name: 'Mallory Admin', email: 'mallory@example.com', role: 'ADMIN' }).expect(403);
    await api('post', '/v1/logistics/staff', t.MANAGER).send({ name: 'Mallory Moa', email: 'mallory2@example.com', role: 'MOA' }).expect(403);
  });

  it('creates a storekeeper bound to a warehouse, then edits, resets and deactivates it', async () => {
    const whs = items((await api('get', '/v1/warehouses?pageSize=50', t.MANAGER).expect(200)).body);
    const mojo = whs.find((w: any) => w.code === 'WH-MOJO');

    await api('post', '/v1/logistics/staff', t.MANAGER).send({ name: 'New Storekeeper', email: 'new.store@eslse.gov.et', role: 'WAREHOUSE_OPERATOR' }).expect(422);

    const created = (await api('post', '/v1/logistics/staff', t.MANAGER)
      .send({ name: 'New Storekeeper', email: 'new.store@eslse.gov.et', phone: '0911000111', role: 'WAREHOUSE_OPERATOR', warehouseId: mojo.id }).expect(201)).body;
    expect(created.temporaryPassword).toBeTruthy();
    expect(created.user.warehouse.code).toBe('WH-MOJO');

    const id = created.user.id;
    const edited = (await api('patch', `/v1/logistics/staff/${id}`, t.MANAGER).send({ title: 'Senior storekeeper' }).expect(200)).body;
    expect(edited.title).toBe('Senior storekeeper');
    await api('patch', `/v1/logistics/staff/${id}`, t.MANAGER).send({ role: 'ADMIN' }).expect(403);

    const reset = (await api('post', `/v1/logistics/staff/${id}/reset-password`, t.MANAGER).send({}).expect(200)).body;
    expect(reset.temporaryPassword).toBeTruthy();

    await api('post', `/v1/logistics/staff/${id}/deactivate`, t.MANAGER).send({ reason: 'Left the organisation' }).expect(200);
    await api('post', `/v1/logistics/staff/${id}/reactivate`, t.MANAGER).send({}).expect(200);
  });

  it('links a new DRIVER login to an unlinked driver profile', async () => {
    const drivers = items((await api('get', '/v1/drivers?pageSize=100', t.MANAGER).expect(200)).body);
    const free = drivers.find((d: any) => !d.userId);
    expect(free).toBeTruthy();
    const created = (await api('post', '/v1/logistics/staff', t.MANAGER)
      .send({ name: `${free.firstName} ${free.lastName}`, email: 'driver.login@eslse.gov.et', role: 'DRIVER', driverId: free.id }).expect(201)).body;
    expect(created.user.driver.id).toBe(free.id);
    await api('post', '/v1/logistics/staff', t.MANAGER)
      .send({ name: 'Second Login', email: 'driver.login2@eslse.gov.et', role: 'DRIVER', driverId: free.id }).expect(409);
  });
});
