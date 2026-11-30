import { DataSource } from 'typeorm';
import { DEMO_PASSWORD, SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { DemandDocument, DocumentSignature } from '../src/modules/national/entities/demand-document.entities';
import { OutboxMessage } from '../src/modules/outbox/entities/outbox-message.entity';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';

describe('Formal Demand Document & Sequential Digital Signing (Stage D e2e - REQ-1.3-005)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who?: string) =>
    t.call(method, url, who ? tok[who] : undefined);

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);

    tok.MOA_PLANNER = await t.loginAsUser(SEED_USERS.MOA);
    tok.FTWG_CHAIR = await t.loginAsUser('kassa.mengistu@ftwg.gov.et');
    tok.ATI_DG = await t.loginAsUser('mandefro.nigussie@ati.gov.et');
    tok.MOA_MINISTER = await t.loginAsUser('melesse.mekonnen@moa.gov.et');
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);

    // Ensure an FTWG session is closed with CONSENSUS_REACHED before document generation
    const ftwg = await api('post', '/national/ftwg/sessions', 'FTWG_CHAIR')
      .send({ title: 'Meher 2026 Consensus Gate Check', agenda: 'Endorse demand before document generation' })
      .expect(201);
    await api('post', `/national/ftwg/sessions/${ftwg.body.id}/vote`, 'FTWG_CHAIR')
      .send({ vote: 'FAVOR', comment: 'Endorsed for document generation' })
      .expect(200);
    await api('post', `/national/ftwg/sessions/${ftwg.body.id}/close`, 'FTWG_CHAIR')
      .send({})
      .expect(200);
  });

  afterAll(async () => {
    await t.close();
  });

  let rejectionDocId: string;
  let finalDocId: string;

  it('POST /api/national/documents: creates demand document, freezes content, initializes 3 sequential steps', async () => {
    // Unauthorized attempt by regional user
    await api('post', '/national/documents', 'AMHARA').expect(403);

    // Authorized generation by MoA National Planning Officer
    const res = await api('post', '/national/documents', 'MOA_PLANNER').expect(201);
    const doc = res.body;

    expect(doc).toHaveProperty('id');
    expect(doc).toHaveProperty('documentNo');
    expect(doc.documentNo).toMatch(/^MOA\/DEMAND\/\d{4}\/\d{4}$/);
    expect(doc.status).toBe('SIGNING');
    expect(doc.watermark).toBe('Draft');
    expect(doc.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/);

    // Frozen content structure
    expect(doc.content).toHaveProperty('nationalDemand');
    expect(doc.content).toHaveProperty('regionalBreakdown');
    expect(doc.content).toHaveProperty('netImportRequirement');
    expect(doc.content).toHaveProperty('procurementSchedule');

    // 3 sequential signatures initialized
    expect(doc.signatories).toHaveLength(3);
    const [s1, s2, s3] = doc.signatories;
    expect(s1.step).toBe(1);
    expect(s1.title).toBe('FTWG Chair');
    expect(s1.status).toBe('PENDING');

    expect(s2.step).toBe(2);
    expect(s2.title).toBe('ATI Director General');
    expect(s2.status).toBe('PENDING');

    expect(s3.step).toBe(3);
    expect(s3.title).toBe('MoA State Minister');
    expect(s3.status).toBe('PENDING');

    expect(doc.nextSignatory).toMatchObject({ step: 1, title: 'FTWG Chair' });

    rejectionDocId = doc.id;

    // Concurrent document creation while one is in SIGNING is blocked (409)
    await api('post', '/national/documents', 'MOA_PLANNER').expect(409);
  });

  it('POST /api/national/documents/:id/reject: active signatory can reject with mandatory comments', async () => {
    // Rejection without comments fails (422 validation failed)
    await api('post', `/national/documents/${rejectionDocId}/reject`, 'FTWG_CHAIR')
      .send({ comments: '' })
      .expect(422);

    // Valid rejection with comments
    const reason = 'Regional demand breakdown for Afar region requires adjustment based on Belg trends';
    const res = await api('post', `/national/documents/${rejectionDocId}/reject`, 'FTWG_CHAIR')
      .send({ comments: reason })
      .expect(200);

    expect(res.body.status).toBe('REJECTED');
    const s1 = res.body.signatories.find((s: any) => s.step === 1);
    expect(s1.status).toBe('REJECTED');
    expect(s1.comments).toBe(reason);

    // Verify audit record
    const audit = await ds.getRepository(AuditLog).findOne({
      where: { action: 'DEMAND_DOCUMENT_REJECTED', target: rejectionDocId }
    });
    expect(audit).toBeDefined();
  });

  it('POST /api/national/documents: generates new document for sequential signing after rejection', async () => {
    const res = await api('post', '/national/documents', 'MOA_PLANNER').expect(201);
    expect(res.body.status).toBe('SIGNING');
    finalDocId = res.body.id;
  });

  it('POST /api/national/documents/:id/sign: enforces sequential signing order (out-of-order fails 403)', async () => {
    // MoA State Minister attempts to sign Step 1 (out of order -> 403)
    const errMoa = await api('post', `/national/documents/${finalDocId}/sign`, 'MOA_MINISTER')
      .send({ pin: '1234' })
      .expect(403);
    expect(errMoa.body.error.message).toContain('Next signatory is the FTWG Chair');

    // ATI DG attempts to sign Step 1 (out of order -> 403)
    const errAti = await api('post', `/national/documents/${finalDocId}/sign`, 'ATI_DG')
      .send({ pin: '1234' })
      .expect(403);
    expect(errAti.body.error.message).toContain('Next signatory is the FTWG Chair');

    // Non-signatory (Regional Bureau) attempts to sign -> 403
    await api('post', `/national/documents/${finalDocId}/sign`, 'AMHARA')
      .send({ pin: '1234' })
      .expect(403);
  });

  it('POST /api/national/documents/:id/sign: executes full sequential signing flow (FTWG -> ATI -> MoA)', async () => {
    // Step 1: FTWG Chair signs
    const step1Res = await api('post', `/national/documents/${finalDocId}/sign`, 'FTWG_CHAIR')
      .send({ pin: '1234' })
      .expect(200);

    expect(step1Res.body.status).toBe('SIGNING');
    const s1 = step1Res.body.signatories.find((s: any) => s.step === 1);
    expect(s1.status).toBe('SIGNED');
    expect(s1.signerName).toContain('Kassa Mengistu');
    expect(s1.signatureId).toBeDefined();
    expect(step1Res.body.nextSignatory).toMatchObject({ step: 2, title: 'ATI Director General' });

    // Step 2: ATI Director General signs
    const step2Res = await api('post', `/national/documents/${finalDocId}/sign`, 'ATI_DG')
      .send({ pin: '1234' })
      .expect(200);

    expect(step2Res.body.status).toBe('SIGNING');
    const s2 = step2Res.body.signatories.find((s: any) => s.step === 2);
    expect(s2.status).toBe('SIGNED');
    expect(s2.signerName).toContain('Mandefro Nigussie');
    expect(step2Res.body.nextSignatory).toMatchObject({ step: 3, title: 'MoA State Minister' });

    // Step 3: MoA State Minister signs (Final Step)
    const step3Res = await api('post', `/national/documents/${finalDocId}/sign`, 'MOA_MINISTER')
      .send({ pin: '1234' })
      .expect(200);

    expect(step3Res.body.status).toBe('FINAL');
    expect(step3Res.body.watermark).toBe('Official Document');
    expect(step3Res.body.finalizedAt).toBeDefined();
    expect(step3Res.body.nextSignatory).toBeNull();

    const s3 = step3Res.body.signatories.find((s: any) => s.step === 3);
    expect(s3.status).toBe('SIGNED');
    expect(s3.signerName).toContain('Melesse Mekonnen');

    // Verify outbox dissemination messages were enqueued upon reaching FINAL
    const outboxRepo = ds.getRepository(OutboxMessage);
    const outboxMsgs = await outboxRepo.find({
      order: { createdAt: 'DESC' },
      take: 5
    });

    const eabcMsg = outboxMsgs.find((m: any) => (m.payload as any)?.target === 'EABC_PROCUREMENT');
    expect(eabcMsg).toBeDefined();
    expect((eabcMsg?.payload as any)?.action).toBe('INITIATE_IMPORT_TENDERS');

    const regionsMsg = outboxMsgs.find((m: any) => (m.payload as any)?.target === 'REGIONAL_BUREAU_HEADS');
    expect(regionsMsg).toBeDefined();
    expect((regionsMsg?.payload as any)?.action).toBe('CONFIRM_REGIONAL_QUOTAS');
  });

  it('GET /api/national/documents/:id/verify: confirms cryptographic integrity and all signatures valid', async () => {
    const res = await api('get', `/national/documents/${finalDocId}/verify`, 'MOA_PLANNER').expect(200);
    const body = res.body;

    expect(body.documentId).toBe(finalDocId);
    expect(body.status).toBe('FINAL');
    expect(body.contentIntact).toBe(true);
    expect(body.valid).toBe(true);

    expect(body.signatures).toHaveLength(3);
    for (const s of body.signatures) {
      expect(s.status).toBe('SIGNED');
      expect(s.verification?.valid).toBe(true);
    }
  });

  it('GET /api/national/documents/:id/pdf: exports official PDF document with letterhead and signature blocks', async () => {
    const res = await api('get', `/national/documents/${finalDocId}/pdf`, 'MOA_PLANNER').expect(200);

    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('.pdf');

    const buf = Buffer.from(res.body);
    expect(buf.length).toBeGreaterThan(1000);
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
});
