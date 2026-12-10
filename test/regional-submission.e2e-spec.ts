import { DataSource } from 'typeorm';
import { DEMO_PIN } from '../src/database/seeds/seed.service';
import { submissionId } from '../src/modules/demand/entities/demand-submission.entity';
import {
  packageId,
  DemandPackage,
  DemandPackageMember,
  DemandPackageLine
} from '../src/modules/reviews/packages/entities/demand-package.entity';
import { DemandTotal, ALL_TYPES } from '../src/modules/aggregation/entities/demand-total.entity';
import { RegionalSubmission } from '../src/modules/regional/entities/regional-submission.entity';
import { RegionalSubmissionDocument } from '../src/modules/regional/entities/regional-submission-document.entity';
import { OutboxService } from '../src/modules/outbox/outbox.service';
import { OutboxMessage } from '../src/modules/outbox/entities/outbox-message.entity';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { pdf } from './helpers/images';

const SEASON = 'MEHER-2026';
const K1 = packageId(SEASON, 'KEB-01', 1);
const K2 = packageId(SEASON, 'KEB-02', 1);
const W1 = packageId(SEASON, 'WOR-OR-ADAMA', 1);
const Z1 = packageId(SEASON, 'ZONE-OR-ESHEWA', 1);
const R1 = packageId(SEASON, 'REG-OROMIA', 1);

describe('Regional Submission Lifecycle (Stage B e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let outbox: OutboxService;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string) => t.call(method, url, tok[who]);
  const decide = (id: string, who: string, body: object) => api('post', `/reviews/packages/${id}/decision`, who).send(body);

  let v1SubId: string;
  let v2SubId: string;
  let v3SubId: string;

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    outbox = t.app.get(OutboxService);

    for (const [k, email] of Object.entries({
      WONJI: SEED_USERS.WONJI_KEBELE,
      ADMIN: SEED_USERS.ADMIN,
      ADAMA: SEED_USERS.ADAMA_WOREDA,
      ZONE: SEED_USERS.EAST_SHEWA_ZONE,
      OROMIA_HEAD: SEED_USERS.OROMIA_REGION,
      OROMIA_EXPERT: SEED_USERS.OROMIA_EXPERT,
      AMHARA_HEAD: SEED_USERS.AMHARA_REGION
    })) {
      tok[k] = await t.loginAsUser(email);
    }
    tok.MOA = await t.loginAs('MOA');

    // 1. Create second farmer in Wonji (KEB-02) and approve submission
    const r = await api('post', '/farmers', 'ADMIN').send({
      firstName: 'SubTest',
      lastName: 'Farmer',
      phone: '0911998877',
      landCertNumber: `NRLAIS-OR-AD-${Date.now().toString().slice(-5)}-2026`,
      farmSizeHa: 3,
      landTenure: 'Owner',
      reqNpsb: 3,
      reqUrea: 3.5,
      consent: true,
      kebeleId: 'KEB-02'
    });
    expect(r.status).toBe(201);
    const rev = await api('post', `/reviews/kebele/submissions/${submissionId(SEASON, r.body.id)}/review`, 'ADMIN').send({
      action: 'APPROVE',
      pin: DEMO_PIN
    });
    expect(rev.status).toBe(200);

    // 2. Submit KEB-01 and KEB-02 packages
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}`, 'WONJI')).body.id).toBe(K1);
    expect((await api('post', `/reviews/packages/${K1}/submit`, 'WONJI').send({ pin: DEMO_PIN })).status).toBe(200);
    expect((await api('get', `/reviews/packages/kebele/current?seasonId=${SEASON}&unitId=KEB-02`, 'ADMIN')).body.id).toBe(K2);
    expect((await api('post', `/reviews/packages/${K2}/submit`, 'ADMIN').send({ pin: DEMO_PIN })).status).toBe(200);

    // 3. Woreda approves both kebele packages, forwarding W1 to Zone
    const wApprove = await decide(W1, 'ADAMA', { action: 'APPROVE', pin: DEMO_PIN });
    expect(wApprove.status).toBe(200);

    // 4. Zone approves woreda package, submitting Z1 to Region
    const zApprove = await decide(Z1, 'ZONE', { action: 'APPROVE', pin: DEMO_PIN });
    expect(zApprove.status).toBe(200);

    // 5. Region Head decides / approves at region level (package R1)
    const regApprove = await decide(R1, 'OROMIA_HEAD', { action: 'APPROVE', pin: DEMO_PIN });
    expect(regApprove.status).toBe(200);
  });

  afterAll(() => t.close());

  it('1. Expert prepares draft submission (DRAFT, version 1, payload generated, receipt issued)', async () => {
    const res = await api('post', '/regions/REG-OROMIA/submissions/prepare', 'OROMIA_EXPERT').send({
      seasonId: SEASON,
      comments: 'Initial Meher demand package draft for Oromia'
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      regionId: 'REG-OROMIA',
      seasonId: SEASON,
      version: 1,
      status: 'DRAFT',
      payload: expect.any(Object),
      payloadHash: expect.any(String),
      payloadSizeBytes: expect.any(Number),
      receiptNo: expect.stringMatching(/^RCPT-MOA-OR-/),
      workflowCaseId: expect.any(String)
    });
    expect(res.body.payloadHash).toHaveLength(64);
    expect(res.body.payloadSizeBytes).toBeGreaterThan(0);
    v1SubId = res.body.id;

    // Verify submission appears in regional submissions list
    const list = await api('get', `/regions/REG-OROMIA/submissions?seasonId=${SEASON}`, 'OROMIA_EXPERT');
    expect(list.status).toBe(200);
    expect(list.body.some((s: any) => s.id === v1SubId)).toBe(true);
  });

  it('2. Document upload to MinIO (REGIONAL_DOCUMENTS) attached to submission draft', async () => {
    const uploadRes = await t
      .call('post', `/regions/REG-OROMIA/submissions/${v1SubId}/documents`, tok.OROMIA_EXPERT)
      .field('documentType', 'SOIL_ANALYSIS')
      .attach('file', pdf(), { filename: 'oromia_soil_analysis_2026.pdf', contentType: 'application/pdf' });

    expect(uploadRes.status).toBe(201);
    expect(uploadRes.body).toMatchObject({
      submissionId: v1SubId,
      documentType: 'SOIL_ANALYSIS',
      fileName: 'oromia_soil_analysis_2026.pdf',
      mimeType: 'application/pdf',
      sizeBytes: expect.any(Number)
    });

    // List documents as Bureau Head and MoA
    const docListHead = await api('get', `/regions/REG-OROMIA/submissions/${v1SubId}/documents`, 'OROMIA_HEAD');
    expect(docListHead.status).toBe(200);
    expect(docListHead.body).toHaveLength(1);
    expect(docListHead.body[0].documentType).toBe('SOIL_ANALYSIS');

    const docListMoa = await api('get', `/regions/REG-OROMIA/submissions/${v1SubId}/documents`, 'MOA');
    expect(docListMoa.status).toBe(200);
    expect(docListMoa.body).toHaveLength(1);
  });

  it('3. Pre-submission checks report blocking issues when remaining zones lack approved packages', async () => {
    const checkRes = await api('get', `/regions/REG-OROMIA/pre-submission-check?seasonId=${SEASON}`, 'OROMIA_EXPERT');
    expect(checkRes.status).toBe(200);
    expect(checkRes.body.passed).toBe(false);
    expect(checkRes.body.issues.some((i: any) => i.severity === 'BLOCKING' && i.check === 'COMPLETENESS')).toBe(true);

    // Attempting send-for-approval must be rejected due to blocking data-quality issues
    const sendRes = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/send-for-approval`, 'OROMIA_EXPERT').send({
      comments: 'Attempting to send with incomplete zones'
    });
    expect(sendRes.status).toBe(422);
    expect(sendRes.body.error?.message).toMatch(/pre-submission check|blocking/i);
  });

  it('4. Approving remaining zones clears blocking checks', async () => {
    // Satisfy all zone packages for Oromia in the database (ZONE-OR-ARSI, ZONE-OR-WESTSHEWA)
    const otherZones = ['ZONE-OR-ARSI', 'ZONE-OR-WESTSHEWA'];
    const regPkg = await ds.getRepository(DemandPackage).findOneOrFail({
      where: { adminUnitId: 'REG-OROMIA', seasonId: SEASON, unitType: 'REGION' }
    });

    for (const zoneId of otherZones) {
      const zPkg = ds.getRepository(DemandPackage).create({
        id: packageId(SEASON, zoneId, 1),
        adminUnitId: zoneId,
        unitType: 'ZONE',
        seasonId: SEASON,
        status: 'APPROVED',
        revision: 1,
        finalApprovedBy: 'Seed Zone Director',
        totalApprovedQtl: 1000
      });
      await ds.getRepository(DemandPackage).save(zPkg);

      const member = ds.getRepository(DemandPackageMember).create({
        packageId: regPkg.id,
        childPackageId: zPkg.id,
        approvedQtl: 1000,
        lines: { Urea: 500, NPSB: 500 }
      });
      await ds.getRepository(DemandPackageMember).save(member);
    }

    // Ensure demand_totals has REGION_APPROVED total > 0
    await ds.getRepository(DemandTotal).save({
      seasonId: SEASON,
      unitId: 'REG-OROMIA',
      unitType: 'REGION',
      stage: 'REGION_APPROVED',
      fertilizerType: ALL_TYPES,
      quintals: 5000,
      farmerCount: 1200
    });

    const checkRes = await api('get', `/regions/REG-OROMIA/pre-submission-check?seasonId=${SEASON}`, 'OROMIA_EXPERT');
    expect(checkRes.status).toBe(200);
    expect(checkRes.body.passed).toBe(true);
    expect(checkRes.body.issues.filter((i: any) => i.severity === 'BLOCKING')).toHaveLength(0);
  });

  it('5. Expert sends submission for Bureau Head approval (DRAFT → PENDING_APPROVAL)', async () => {
    const res = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/send-for-approval`, 'OROMIA_EXPERT').send({
      comments: 'All zones approved. Ready for Bureau Head signoff.'
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PENDING_APPROVAL');
  });

  it('6. Bureau Head returns submission to expert with comments (PENDING_APPROVAL → RETURNED)', async () => {
    const res = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/return`, 'OROMIA_HEAD').send({
      comments: 'Please verify the Arsi zone soil acidity adjustment before final signoff.'
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('RETURNED');

    // Expert re-sends for approval after making notes
    const resend = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/send-for-approval`, 'OROMIA_EXPERT').send({
      comments: 'Arsi soil adjustment verified with NSIS atlas. Ready for approval.'
    });
    expect(resend.status).toBe(200);
    expect(resend.body.status).toBe('PENDING_APPROVAL');
  });

  it('7. Role restrictions: expert and other region head cannot approve', async () => {
    // Expert lacks region:approve permission
    const expertApprove = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/approve`, 'OROMIA_EXPERT').send({
      pin: DEMO_PIN
    });
    expect(expertApprove.status).toBe(403);

    // Amhara Head is out of scope for Oromia
    const amharaApprove = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/approve`, 'AMHARA_HEAD').send({
      pin: DEMO_PIN
    });
    expect(amharaApprove.status).toBe(403);
    expect(amharaApprove.body.error?.code).toBe('OUT_OF_SCOPE');
  });

  it('8. Bureau Head signs with PIN/password → SUBMITTED and enqueues outbox message', async () => {
    const res = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/approve`, 'OROMIA_HEAD').send({
      pin: DEMO_PIN,
      comments: 'Final Oromia Demand Approved by Head of BoA'
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('SUBMITTED');
    expect(res.body.submittedBy).toBeDefined();
    expect(res.body.signatureId).toBeDefined();

    // Verify outbox message was created
    const [msg] = await ds.query(
      `SELECT * FROM outbox_messages WHERE channel = 'EXTERNAL_API' AND payload->>'submissionId' = $1`,
      [v1SubId]
    );
    expect(msg).toBeDefined();
    expect(msg.status).toBe('PENDING');
    expect(msg.payload.submissionId).toBe(v1SubId);
  });

  it('9. Outbox draining delivers via MoaDeliveryAdapter → SENT and sets ackDueAt', async () => {
    // Drain outbox messages
    const processed = await outbox.drain();
    expect(processed).toBeGreaterThanOrEqual(1);

    const [msg] = await ds.query(
      `SELECT * FROM outbox_messages WHERE channel = 'EXTERNAL_API' AND payload->>'submissionId' = $1`,
      [v1SubId]
    );
    expect(msg.status).toBe('SENT');
    expect(msg.ack_due_at).toBeDefined();

    // Verify submission record links the outboxMessageId
    const sub = await ds.getRepository(RegionalSubmission).findOneOrFail({ where: { id: v1SubId } });
    expect(sub.outboxMessageId).toBe(msg.id);

    // The delivery to MoA moves the submission to RECEIVED and the version list shows the acknowledgement deadline
    expect(sub.status).toBe('RECEIVED');
    expect(sub.receivedAt).not.toBeNull();
    const list = await api('get', `/regions/REG-OROMIA/submissions?seasonId=${SEASON}`, 'OROMIA_EXPERT');
    expect(list.body.find((x: any) => x.id === v1SubId)).toMatchObject({ status: 'RECEIVED', ackDueAt: expect.any(String), receivedAt: expect.any(String) });
  });

  it('10. MoA officer acknowledges submission → ACKNOWLEDGED and acks outbox message', async () => {
    const res = await api('post', `/regions/REG-OROMIA/submissions/${v1SubId}/acknowledge`, 'MOA').send({
      pin: DEMO_PIN,
      comments: 'Official receipt and demand figures validated at MoA National Input Desk'
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ACKNOWLEDGED');

    const ackSub = await ds.getRepository(RegionalSubmission).findOneOrFail({ where: { id: v1SubId } });
    expect(ackSub.status).toBe('ACKNOWLEDGED');
    expect(ackSub.acknowledgedAt).toBeDefined();
    expect(ackSub.acknowledgedBy).toBeDefined();

    // Outbox message is marked ACKED
    const [msg] = await ds.query(
      `SELECT * FROM outbox_messages WHERE channel = 'EXTERNAL_API' AND payload->>'submissionId' = $1`,
      [v1SubId]
    );
    expect(msg.status).toBe('ACKED');
    expect(msg.acked_at).toBeDefined();
  });

  /**
   * One submission per season: once a version is pending, sent or acknowledged no other may be prepared.
   * The later tests still need extra versions (withdraw, compare, fallback), so they run with the locking
   * versions set aside for a moment and put back afterwards.
   */
  const withSeasonUnlocked = async (run: () => Promise<void>) => {
    const locked: Array<{ id: string; status: string }> = await ds.query(
      `SELECT id, status FROM regional_submissions WHERE region_id = 'REG-OROMIA' AND season_id = $1
         AND status IN ('PENDING_APPROVAL', 'SUBMITTED', 'RECEIVED', 'ACKNOWLEDGED', 'DELIVERY_FAILED')`,
      [SEASON]
    );
    await ds.query(`UPDATE regional_submissions SET status = 'WITHDRAWN' WHERE id = ANY($1)`, [locked.map((l) => l.id)]);
    try {
      await run();
    } finally {
      for (const l of locked) await ds.query(`UPDATE regional_submissions SET status = $2 WHERE id = $1`, [l.id, l.status]);
    }
  };

  it('10b. Only one submission per season: no new version once MoA has acknowledged one', async () => {
    const prep = await api('post', '/regions/REG-OROMIA/submissions/prepare', 'OROMIA_EXPERT').send({ seasonId: SEASON });
    expect(prep.status).toBe(409);
    expect(prep.body.error?.message).toMatch(/already acknowledged version 1/);
    const [{ n }] = await ds.query(`SELECT count(*)::int AS n FROM regional_submissions WHERE region_id = 'REG-OROMIA' AND season_id = $1`, [SEASON]);
    expect(n).toBe(1);
  });

  it('11. Withdrawal: Bureau Head withdraws a submission draft/pending approval', async () => {
    await withSeasonUnlocked(async () => {
      // Prepare version 2
      const prep = await api('post', '/regions/REG-OROMIA/submissions/prepare', 'OROMIA_EXPERT').send({
        seasonId: SEASON,
        comments: 'Revision 2 test draft'
      });
      expect(prep.status).toBe(201);
      expect(prep.body.version).toBe(2);
      v2SubId = prep.body.id;

      // Send for approval
      const send = await api('post', `/regions/REG-OROMIA/submissions/${v2SubId}/send-for-approval`, 'OROMIA_EXPERT').send({});
      expect(send.status).toBe(200);
      expect(send.body.status).toBe('PENDING_APPROVAL');
      // The Bureau Head sees the notification in the bell (matched on the base role REGION and the region)
      const bell = await api('get', '/notifications', 'OROMIA_HEAD');
      expect(JSON.stringify(bell.body)).toMatch(/regional demand ready for approval/);

      // While version 2 waits for the Bureau Head, no third version can be prepared
      expect((await api('post', '/regions/REG-OROMIA/submissions/prepare', 'OROMIA_EXPERT').send({ seasonId: SEASON })).status).toBe(409);

      // Bureau Head withdraws
      const withdrawRes = await api('post', `/regions/REG-OROMIA/submissions/${v2SubId}/withdraw`, 'OROMIA_HEAD').send({
        reason: 'Withdrawn by BoA due to updated land registry census data.'
      });
      expect(withdrawRes.status).toBe(200);
      expect(withdrawRes.body.status).toBe('WITHDRAWN');
      expect(withdrawRes.body.withdrawnAt).toBeDefined();
      expect(withdrawRes.body.withdrawnReason).toBe('Withdrawn by BoA due to updated land registry census data.');
    });
  });

  it('12. Version comparison between version 1 and version 2', async () => {
    const compareRes = await api('get', `/regions/REG-OROMIA/submissions/compare?from=1&to=2`, 'OROMIA_EXPERT');
    expect(compareRes.status).toBe(200);
    expect(compareRes.body).toMatchObject({
      from: 1,
      to: 2,
      fromStatus: 'ACKNOWLEDGED',
      toStatus: 'WITHDRAWN',
      changes: expect.any(Array)
    });
  });

  it('12b. Comparison lists the zones; the version list carries tracking dates; MoA inbox and audited download', async () => {
    const compare = await api('get', `/regions/REG-OROMIA/submissions/compare?from=1&to=2`, 'OROMIA_EXPERT');
    expect(Array.isArray(compare.body.zones)).toBe(true);
    expect(compare.body.zones[0]).toMatchObject({ zoneId: expect.any(String), change: expect.stringMatching(/ADDED|REMOVED|CHANGED|SAME/), byType: expect.any(Array) });
    expect(compare.body).toHaveProperty('commentsChanged');

    const list = await api('get', `/regions/REG-OROMIA/submissions?seasonId=${SEASON}`, 'OROMIA_EXPERT');
    const v1 = list.body.find((x: any) => x.version === 1);
    const v2 = list.body.find((x: any) => x.version === 2);
    expect(v1).toHaveProperty('receivedAt');
    expect(v1.acknowledgedAt).not.toBeNull();
    expect(v2.withdrawnReason).toMatch(/Withdrawn by BoA/);

    const inbox = await api('get', '/regions/submissions/inbox', 'MOA');
    expect(inbox.status).toBe(200);
    expect(inbox.body.find((x: any) => x.id === v1SubId)).toMatchObject({ regionId: 'REG-OROMIA', regionName: expect.any(String), status: 'ACKNOWLEDGED', version: 1 });
    expect(inbox.body.every((x: any) => ['SUBMITTED', 'RECEIVED', 'ACKNOWLEDGED', 'DELIVERY_FAILED'].includes(x.status))).toBe(true);
    expect((await api('get', '/regions/submissions/inbox', 'OROMIA_HEAD')).status).toBe(403);

    const file = await api('get', `/regions/REG-OROMIA/submissions/${v1SubId}/download`, 'OROMIA_HEAD');
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toMatch(/attachment; filename="efmis-.*\.json"/);
    expect(file.body).toMatchObject({ schemaVersion: 1, status: 'ACKNOWLEDGED', payload: expect.any(Object) });
    const [audit] = await ds.query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'REGIONAL_SUBMISSION_DOWNLOADED' AND target = $1`, [v1SubId]);
    expect(audit.n).toBe(1);
    expect((await api('get', `/regions/REG-OROMIA/submissions/${v1SubId}/download`, 'AMHARA_HEAD')).status).toBe(403);
  });

  it('12c. The submission package as PDF, Excel and CSV carries receipt, zones, checks and approval history', async () => {
    const get = (format: string, who = 'OROMIA_HEAD') =>
      api('get', `/regions/REG-OROMIA/submissions/${v1SubId}/export?format=${format}`, who).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    const csv = await get('csv');
    expect(csv.status).toBe(200);
    const text = (csv.body as Buffer).toString('utf8');
    for (const part of ['Receipt', 'RCPT-MOA-', 'Summary by fertilizer type (MT)', 'By zone', 'Pre-submission checks', 'Approval history', 'APPROVE']) expect(text).toContain(part);
    expect((await get('pdf')).body.subarray(0, 4).toString()).toBe('%PDF');
    expect((await get('xlsx')).body.subarray(0, 2).toString()).toBe('PK');
    expect((await get('csv', 'AMHARA_HEAD')).status).toBe(403);
  });

  it('13a. A delivery that gives up moves the submission to DELIVERY_FAILED', async () => {
    const [{ id: sid }] = await ds.query(`SELECT id FROM regional_submissions WHERE region_id = 'REG-OROMIA' ORDER BY version DESC LIMIT 1`);
    await ds.query(`UPDATE regional_submissions SET status = 'SUBMITTED' WHERE id = $1`, [sid]);
    await outbox.enqueue({ channel: 'EXTERNAL_API', payload: { destination: 'MOA_NATIONAL', submissionId: sid, simulateFailure: true }, maxAttempts: 1 }, ds.manager);
    await outbox.drain();
    const after = await ds.getRepository(RegionalSubmission).findOneOrFail({ where: { id: sid } });
    expect(after.status).toBe('DELIVERY_FAILED');
  });

  it('13. Manual fallback records physical/courier delivery when electronic delivery fails', async () => {
    await withSeasonUnlocked(async () => {
      // Prepare version 3
      const prep = await api('post', '/regions/REG-OROMIA/submissions/prepare', 'OROMIA_EXPERT').send({
        seasonId: SEASON,
        comments: 'Revision 3 for fallback test'
      });
      expect(prep.status).toBe(201);
      expect(prep.body.version).toBe(3);
      v3SubId = prep.body.id;

      await api('post', `/regions/REG-OROMIA/submissions/${v3SubId}/send-for-approval`, 'OROMIA_EXPERT').send({});
      await api('post', `/regions/REG-OROMIA/submissions/${v3SubId}/approve`, 'OROMIA_HEAD').send({ pin: DEMO_PIN });
    });

    // Mark manual fallback
    const fallbackRes = await api('post', `/regions/REG-OROMIA/submissions/${v3SubId}/manual-fallback`, 'OROMIA_HEAD').send({
      channel: 'OFFICIAL_DIPLOMATIC_COURIER',
      note: 'Dispatch parcel #ET-MOA-OR-9912 hand-delivered to MoA Registry'
    });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.status).toBe('SUBMITTED');

    const [audit] = await ds.query(
      `SELECT * FROM audit_log WHERE action = 'REGIONAL_SUBMISSION_MANUAL_FALLBACK' AND target = $1`,
      [v3SubId]
    );
    expect(audit).toBeDefined();
    const details = typeof audit.details === 'string' ? JSON.parse(audit.details) : audit.details;
    expect(details?.channel).toBe('OFFICIAL_DIPLOMATIC_COURIER');
  });
});
