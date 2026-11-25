import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { QuotaLetter } from '../src/modules/quota/entities/quota.entities';
import { OutboxMessage } from '../src/modules/outbox/entities/outbox-message.entity';

describe('Electronic Quota Letters with Digital Signatures & Outbox Dispatch (Stage C e2e - REQ-1.4-006)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) =>
    t.call(method, url, tok[who]);

  beforeAll(async () => {
    t = await startTestApi({ seed: true });
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);
    tok.OROMIA = await t.loginAsUser(SEED_USERS.OROMIA_REGION);
    tok.WONJI = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
  });

  afterAll(async () => {
    await t.close();
  });

  let draftLetterId: string;
  let directLetterId: string;

  it('MoA creates a draft quota letter without signature credentials (status = DRAFT)', async () => {
    const res = await api('post', '/quota/letters', 'MOA').send({
      regionIds: ['REG-AMHARA']
    }).expect(201);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBe(1);

    const letter = res.body[0];
    expect(letter.id).toBeDefined();
    expect(letter.regionId).toBe('REG-AMHARA');
    expect(letter.status).toBe('DRAFT');
    expect(letter.signature).toBeNull();
    expect(letter.controlNo).toMatch(/^MOA\/QUOTA\/\d{4}\/\d{4}$/);
    expect(letter.content).toBeDefined();
    expect(letter.content.totalQuota).toBeDefined();
    expect(letter.content.deliveryWindows).toBeDefined();
    expect(letter.content.deliveryWindows.window1BasalMT).toBeGreaterThanOrEqual(0);
    expect(letter.content.deliveryWindows.window2MainMT).toBeGreaterThanOrEqual(0);
    expect(letter.content.deliveryWindows.window3LateMT).toBeGreaterThanOrEqual(0);
    expect(letter.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(letter.verificationCode).toContain('VERIFY-MOA-QUOTA-');

    draftLetterId = letter.id;
  });

  it('State Minister digitally signs the draft quota letter under Proclamation No. 1078/2018', async () => {
    const signPayload = {
      pin: '1234'
    };

    const res = await api('post', `/quota/letters/${draftLetterId}/sign`, 'MOA')
      .send(signPayload)
      .expect(200);

    expect(res.body.id).toBe(draftLetterId);
    expect(res.body.status).toBe('SENT');
    expect(res.body.signature).toBeDefined();
    expect(res.body.signature.signer).toBeDefined();
    expect(res.body.signature.signedAt).toBeDefined();
    expect(res.body.signature.hash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(res.body.signature.method).toBe('PIN');

    // Verify outbox message enqueued for REGIONAL_BUREAU_HEADS
    const outboxRepo = ds.getRepository(OutboxMessage);
    const outboxMsgs = await outboxRepo.find({ order: { createdAt: 'DESC' } });
    const letterMsg = outboxMsgs.find(m => m.payload?.letterId === draftLetterId);

    expect(letterMsg).toBeDefined();
    expect(letterMsg?.payload?.target).toBe('REGIONAL_BUREAU_HEADS');
    expect(letterMsg?.payload?.type).toBe('QUOTA_LETTER_DISPATCHED');
    expect(letterMsg?.payload?.regionId).toBe('REG-AMHARA');
  });

  it('MoA creates and directly signs quota letters in one request with PIN', async () => {
    const res = await api('post', '/quota/letters', 'MOA').send({
      regionIds: ['REG-OROMIA'],
      pin: '1234'
    }).expect(201);

    expect(res.body.length).toBe(1);
    const letter = res.body[0];
    expect(letter.status).toBe('SENT');
    expect(letter.signature).toBeDefined();
    expect(letter.signature.hash).toMatch(/^sha256:/);

    directLetterId = letter.id;

    // Verify outbox message created
    const outboxRepo = ds.getRepository(OutboxMessage);
    const outboxMsg = await outboxRepo.findOne({
      where: { dedupeKey: `QUOTA-LETTER-${directLetterId}` }
    });
    expect(outboxMsg).toBeDefined();
    expect(outboxMsg?.payload?.target).toBe('REGIONAL_BUREAU_HEADS');
  });

  it('Regional bureau head reads the letter -> readAt recorded and status transitions to READ', async () => {
    // Amhara reads the letter
    const res = await api('get', `/quota/letters/${draftLetterId}`, 'AMHARA').expect(200);
    expect(res.body.id).toBe(draftLetterId);
    expect(res.body.readAt).toBeDefined();
    expect(res.body.status).toBe('READ');
  });

  it('Regional bureau head formally acknowledges receipt of quota letter', async () => {
    const res = await api('post', `/quota/letters/${draftLetterId}/acknowledge`, 'AMHARA').expect(200);

    expect(res.body.id).toBe(draftLetterId);
    expect(res.body.status).toBe('ACKNOWLEDGED');
    expect(res.body.acknowledgedAt).toBeDefined();
    expect(res.body.acknowledgedBy).toBeDefined();

    // Re-acknowledging throws 409 Conflict
    await api('post', `/quota/letters/${draftLetterId}/acknowledge`, 'AMHARA').expect(409);
  });

  it('HTML print letter endpoint renders complete official directive format', async () => {
    const res = await api('get', `/quota/letters/${draftLetterId}/print`, 'AMHARA').expect(200);

    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('Ministry of Agriculture');
    expect(res.text).toContain('Mandated 3-Month Delivery Schedule');
    expect(res.text).toContain('Electronically signed by');
    expect(res.text).toContain('VERIFY-MOA-QUOTA-');
  });

  it('Official PDF export endpoint streams valid application/pdf with %PDF- header', async () => {
    const res = await api('get', `/quota/letters/${draftLetterId}/pdf`, 'AMHARA').expect(200);

    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('inline; filename=');
    expect(res.headers['content-disposition']).toContain('.pdf');

    // PDF binary format verification: first 5 bytes must be %PDF-
    const buffer = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text, 'binary');
    const pdfHeader = buffer.subarray(0, 5).toString('ascii');
    expect(pdfHeader).toBe('%PDF-');
  });

  it('rejects unauthorized roles from issuing or acknowledging letters', async () => {
    // Kebele user cannot issue letters
    await api('post', '/quota/letters', 'WONJI').send({
      regionIds: ['REG-AMHARA']
    }).expect(403);

    // Kebele user cannot acknowledge regional letters
    await api('post', `/quota/letters/${directLetterId}/acknowledge`, 'WONJI').expect(403);
  });
});
