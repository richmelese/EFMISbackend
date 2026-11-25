import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { QuotaAdjustmentRequest, QuotaMeeting } from '../src/modules/quota/entities/quota.entities';

describe('Regional Review, Adjustment Requests & Binding Appeals (Stage B e2e - REQ-1.4-002/003)', () => {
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

  let requestId: string;

  it('Regional bureau head submits a quota adjustment request with justification and evidence attachments', async () => {
    const payload = {
      direction: 'INCREASE',
      amountMT: 15000,
      justificationType: 'NEW_IRRIGATION',
      justification: 'Expansion of Kobo-Girana valley pressurized irrigation schemes requiring additional basal fertilizer',
      evidence: [
        { name: 'Kobo_Irrigation_Feasibility_Study.pdf', url: 'https://minio.efmis.gov.et/docs/kobo.pdf' }
      ]
    };

    const res = await api('post', '/quota/adjustment-requests', 'AMHARA').send(payload).expect(201);
    const body = res.body;

    expect(body.id).toBeDefined();
    expect(body.regionId).toBe('REG-AMHARA');
    expect(body.direction).toBe('INCREASE');
    expect(body.amountMT).toBe(15000);
    expect(body.justificationType).toBe('NEW_IRRIGATION');
    expect(body.justification).toContain('Kobo-Girana valley');
    expect(body.evidence).toHaveLength(1);
    expect(body.status).toBe('SUBMITTED');

    requestId = body.id;
  });

  it('rejects adjustment requests from unauthorized roles or without justification', async () => {
    // Kebele user cannot request regional quota adjustments
    await api('post', '/quota/adjustment-requests', 'WONJI').send({
      direction: 'INCREASE',
      amountMT: 5000,
      justificationType: 'NEW_IRRIGATION',
      justification: 'Kebele expansion attempt'
    }).expect(403);

    // Missing justification rejected with 422
    await api('post', '/quota/adjustment-requests', 'OROMIA').send({
      direction: 'INCREASE',
      amountMT: 5000,
      justificationType: 'NEW_IRRIGATION',
      justification: ''
    }).expect(422);
  });

  it('MoA reviews request, sets status UNDER_REVIEW, then partially approves with counter-offer', async () => {
    // Mark under review
    const reviewRes = await api('post', `/quota/adjustment-requests/${requestId}/review`, 'MOA').expect(200);
    expect(reviewRes.body.status).toBe('UNDER_REVIEW');

    // Partial approval with counter-offer: 10,000 MT instead of requested 15,000 MT
    const decisionPayload = {
      decision: 'PARTIALLY_APPROVED',
      decisionMT: 10000,
      pin: '1234',
      comments: 'Approved 10,000 MT based on verified phase 1 pump capacity. Phase 2 expansion deferred to Belg.'
    };

    const decisionRes = await api('post', `/quota/adjustment-requests/${requestId}/decide`, 'MOA')
      .send(decisionPayload)
      .expect(200);

    const body = decisionRes.body;
    expect(body.status).toBe('PARTIALLY_APPROVED');
    expect(body.decisionMT).toBe(10000);
    expect(body.decisionComments).toContain('Approved 10,000 MT based on verified phase 1 pump capacity');
  });

  it('Regional bureau head appeals partial approval with additional justification', async () => {
    const appealPayload = {
      reason: 'Phase 1 and Phase 2 pump stations are fully operational under private-public partnership; requesting full 15,000 MT allocation'
    };

    const appealRes = await api('post', `/quota/adjustment-requests/${requestId}/appeal`, 'AMHARA')
      .send(appealPayload)
      .expect(200);

    expect(appealRes.body.status).toBe('APPEALED');
    expect(appealRes.body.appealReason).toContain('Phase 1 and Phase 2 pump stations');
  });

  it('MoA State Minister issues binding final appeal decision', async () => {
    const finalDecisionPayload = {
      decision: 'APPROVED',
      pin: '1234',
      comments: 'Ministerial determination: PPP verification report confirmed. Full 15,000 MT quota adjustment approved under Proclamation No. 1078/2018.'
    };

    const finalRes = await api('post', `/quota/adjustment-requests/${requestId}/appeal-decision`, 'MOA')
      .send(finalDecisionPayload)
      .expect(200);

    expect(finalRes.body.status).toBe('APPEAL_APPROVED');
    expect(finalRes.body.decisionMT).toBe(15000);
    expect(finalRes.body.decisionComments).toContain('Full 15,000 MT quota adjustment approved');
  });

  it('Virtual Quota Allocation Meeting lifecycle: schedule, join, auto-generate minutes, and conclude (REQ-1.4-003)', async () => {
    // 1. MoA schedules meeting
    const schedulePayload = {
      season: 'Meher 2026',
      title: 'Meher 2026 Virtual Regional Quota Negotiation Meeting',
      agenda: 'Review provisional regional quotas, evaluate regional adjustment requests, and formalize consensus shares'
    };

    const createMeetingRes = await api('post', '/quota/meetings', 'MOA').send(schedulePayload).expect(201);
    const meeting = createMeetingRes.body;

    expect(meeting.id).toBeDefined();
    expect(meeting.status).toBe('SCHEDULED');
    expect(meeting.title).toBe(schedulePayload.title);

    const meetingId = meeting.id;

    // 2. Regional bureau head joins meeting
    const joinRes = await api('post', `/quota/meetings/${meetingId}/join`, 'AMHARA').expect(200);
    expect(joinRes.body.status).toBe('IN_SESSION');
    expect(joinRes.body.attendees.some((a: any) => a.name === 'Amhara' || a.regionId === 'REG-AMHARA')).toBe(true);

    // 3. Auto-generate meeting minutes
    const minutesRes = await api('get', `/quota/meetings/${meetingId}/minutes`, 'MOA').expect(200);
    expect(minutesRes.body.minutesText).toContain('MINISTRY OF AGRICULTURE');
    expect(minutesRes.body.minutesText).toContain('VIRTUAL QUOTA ALLOCATION & NEGOTIATION MINUTES');
    expect(minutesRes.body.minutesText).toContain('Proclamation No. 1078/2018');

    // 4. Conclude meeting with agreed adjustments
    const concludePayload = {
      agreedAdjustments: [
        { requestId, regionId: 'REG-AMHARA', agreedMT: 15000, note: 'Approved under ministerial appeal for Kobo-Girana' }
      ]
    };

    const concludeRes = await api('post', `/quota/meetings/${meetingId}/conclude`, 'MOA')
      .send(concludePayload)
      .expect(200);

    expect(concludeRes.body.status).toBe('CONCLUDED');
    expect(concludeRes.body.concludedAt).toBeDefined();
    expect(concludeRes.body.agreedAdjustments).toHaveLength(1);
    expect(concludeRes.body.minutes).toContain('MINISTRY OF AGRICULTURE');
  });
});
