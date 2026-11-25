import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { PurchaseOrder } from '../src/modules/quota/entities/quota.entities';
import { OutboxMessage } from '../src/modules/outbox/entities/outbox-message.entity';

describe('Automated EABC Purchase Order Transmission & Acknowledgment (Stage D e2e - REQ-1.4-010)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) =>
    t.call(method, url, tok[who]);

  beforeAll(async () => {
    t = await startTestApi({ seed: true });
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.EABC = await t.loginAs('EABC');
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);
  });

  afterAll(async () => {
    await t.close();
  });

  let poId: string;
  let controlNo: string;

  it('rejects unauthenticated or unauthorized users from transmitting purchase orders', async () => {
    // Regional user cannot transmit PO to EABC
    await api('post', '/quota/procurement-requests', 'AMHARA').send({
      priority: 'STANDARD',
      modality: 'OPEN_BID',
      override: true,
      overrideReason: 'Unauthorized test',
      pin: '1234'
    }).expect(403);
  });

  it('requires override reason if demand document is not finalized or override flag is set', async () => {
    await api('post', '/quota/procurement-requests', 'MOA').send({
      priority: 'STANDARD',
      modality: 'OPEN_BID',
      override: true,
      pin: '1234'
    }).expect(400);
  });

  it('MoA Planning Officer transmits formal Purchase Order to EABC with e-signature and outbox dispatch', async () => {
    const res = await api('post', '/quota/procurement-requests', 'MOA').send({
      priority: 'URGENT',
      modality: 'OPEN_BID',
      override: true,
      overrideReason: 'Urgent early procurement authorized for Meher 2026',
      pin: '1234'
    }).expect(201);

    poId = res.body.id;
    controlNo = res.body.controlNo;

    expect(res.body.id).toBeDefined();
    expect(res.body.controlNo).toMatch(/^MOA\/EABC\/PO\/\d{4}\/\d{4}$/);
    expect(res.body.status).toBe('SENT');
    expect(res.body.priority).toBe('URGENT');
    expect(res.body.payload).toBeDefined();
    expect(res.body.payload.netImportRequirement).toBeDefined();
    expect(res.body.payload.byFertilizer).toBeDefined();
    expect(res.body.payload.procurementSchedule).toBeDefined();
    expect(res.body.signature).toBeDefined();
    expect(res.body.signature.method).toBe('PIN');

    // Verify outbox message enqueued to EABC_PROCUREMENT
    const outboxRepo = ds.getRepository(OutboxMessage);
    const msg = await outboxRepo.findOne({
      where: { dedupeKey: `PURCHASE-ORDER-${poId}` }
    });

    expect(msg).toBeDefined();
    expect(msg?.payload?.target).toBe('EABC_PROCUREMENT');
    expect(msg?.payload?.type).toBe('PURCHASE_ORDER_TRANSMITTED');
    expect(msg?.payload?.poId).toBe(poId);
    expect(msg?.payload?.priority).toBe('URGENT');
  });

  it('EABC lists procurement requests and reads detail', async () => {
    const listRes = await api('get', '/quota/procurement-requests', 'EABC').expect(200);
    expect(Array.isArray(listRes.body)).toBe(true);
    const found = listRes.body.find((p: any) => p.id === poId);
    expect(found).toBeDefined();

    const detailRes = await api('get', `/quota/procurement-requests/${poId}`, 'EABC').expect(200);
    expect(detailRes.body.id).toBe(poId);
    expect(detailRes.body.controlNo).toBe(controlNo);
  });

  it('EABC acknowledges Purchase Order and logs initial tender reference', async () => {
    const ackPayload = {
      tenderReference: 'EABC/ICB/FERT-2026/001',
      note: 'International competitive bidding tender advertised in Ethiopian Herald and UN Development Business'
    };

    const res = await api('post', `/quota/procurement-requests/${poId}/acknowledge`, 'EABC')
      .send(ackPayload)
      .expect(200);

    expect(res.body.id).toBe(poId);
    expect(res.body.status).toBe('ACKNOWLEDGED');
    expect(res.body.history).toBeDefined();

    const ackEntry = res.body.history.find((h: any) => h.status === 'ACKNOWLEDGED');
    expect(ackEntry).toBeDefined();
    expect(ackEntry.tenderReference).toBe('EABC/ICB/FERT-2026/001');

    // Duplicate acknowledgement throws 409
    await api('post', `/quota/procurement-requests/${poId}/acknowledge`, 'EABC')
      .send(ackPayload)
      .expect(409);
  });

  it('rejects unauthorized roles from acknowledging procurement requests', async () => {
    // MoA user cannot acknowledge their own purchase order (only EABC can)
    await api('post', `/quota/procurement-requests/${poId}/acknowledge`, 'MOA').send({
      tenderReference: 'INVALID'
    }).expect(403);

    // Regional user cannot acknowledge
    await api('post', `/quota/procurement-requests/${poId}/acknowledge`, 'AMHARA').send({
      tenderReference: 'INVALID'
    }).expect(403);
  });
});
