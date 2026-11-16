import { DataSource } from 'typeorm';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';
import { FtwgSession, FtwgVote, FtwgActionItem } from '../src/modules/national/entities/ftwg.entities';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';

describe('FTWG Collaborative Room & Consensus Voting (Stage C e2e - REQ-1.3-003)', () => {
  let t: TestApi;
  let ds: DataSource;
  const tok: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who?: string) =>
    t.call(method, url, who ? tok[who] : undefined);

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);

    tok.MOA = await t.loginAsUser(SEED_USERS.MOA);
    tok.AMHARA = await t.loginAsUser(SEED_USERS.AMHARA_REGION);
    tok.FTWG_CHAIR = await t.loginAsUser('kassa.mengistu@ftwg.gov.et');
    tok.FTWG_MEMBER = await t.loginAsUser('tigist.alemu@ftwg.gov.et');
  });

  afterAll(async () => {
    await t.close();
  });

  let createdSessionId: string;
  let createdItemId: number;

  it('POST /api/national/ftwg/sessions: creates session by FTWG Chair; unauthorized user blocked (403)', async () => {
    // Unauthorized attempt by regional officer
    await api('post', '/national/ftwg/sessions', 'AMHARA')
      .send({
        title: 'Unauthorized session attempt',
        agenda: 'Should be rejected'
      })
      .expect(403);

    // Authorized creation by FTWG Chair
    const res = await api('post', '/national/ftwg/sessions', 'FTWG_CHAIR')
      .send({
        title: 'FTWG Consensus Review - Meher 2026 Season Plan',
        agenda: 'Review gross national demand, regional share %, carry-over deductions and import phasing'
      })
      .expect(201);

    const body = res.body;
    expect(body).toHaveProperty('id');
    expect(body.title).toBe('FTWG Consensus Review - Meher 2026 Season Plan');
    expect(body.status).toBe('OPEN');
    expect(body.inFavor).toBe(0);
    expect(body.opposed).toBe(0);
    expect(body.abstain).toBe(0);

    createdSessionId = body.id;

    // Verify audit log
    const audit = await ds.getRepository(AuditLog).findOne({
      where: { action: 'FTWG_SESSION_OPENED', target: createdSessionId }
    });
    expect(audit).toBeDefined();
  });

  it('GET /api/national/ftwg/sessions: lists sessions including newly created one', async () => {
    const res = await api('get', '/national/ftwg/sessions', 'FTWG_CHAIR').expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(1);

    const found = res.body.find((s: any) => s.id === createdSessionId);
    expect(found).toBeDefined();
    expect(found.title).toBe('FTWG Consensus Review - Meher 2026 Season Plan');
    expect(found.status).toBe('OPEN');
  });

  it('POST /api/national/ftwg/sessions/:id/action-items: adds action item to session and updates status', async () => {
    // Add action item
    const res = await api('post', `/national/ftwg/sessions/${createdSessionId}/action-items`, 'FTWG_CHAIR')
      .send({
        description: 'Verify soil acidity overlay data for Gojjam corridor against NSIS database',
        assignee: 'Dr. Tigist Alemu (EIAR)',
        dueDate: '2026-11-20'
      })
      .expect(201);

    expect(res.body.actionItems).toHaveLength(1);
    const item = res.body.actionItems[0];
    expect(item.description).toContain('Verify soil acidity overlay');
    expect(item.assignee).toBe('Dr. Tigist Alemu (EIAR)');
    expect(item.status).toBe('OPEN');

    createdItemId = item.id;

    // Update action item status
    const updateRes = await api('patch', `/national/ftwg/action-items/${createdItemId}`, 'FTWG_MEMBER')
      .send({ status: 'COMPLETED' })
      .expect(200);

    const updated = updateRes.body.actionItems.find((a: any) => a.id === createdItemId);
    expect(updated.status).toBe('COMPLETED');
  });

  it('POST /api/national/ftwg/sessions/:id/comments: posts discussion comment in session', async () => {
    const commentRes = await api('post', `/national/ftwg/sessions/${createdSessionId}/comments`, 'FTWG_MEMBER')
      .send({
        text: 'Soil analysis indicates 15% acidity in western zones; recommended NPSB blend is validated.'
      })
      .expect(201);

    expect(commentRes.body).toHaveProperty('id');
    expect(commentRes.body.text).toContain('Soil analysis indicates 15% acidity');

    // Retrieve session and verify comment appears in discussion
    const sessionRes = await api('get', `/national/ftwg/sessions/${createdSessionId}`, 'FTWG_CHAIR').expect(200);
    expect(sessionRes.body.comments.length).toBeGreaterThanOrEqual(1);
    const foundComment = sessionRes.body.comments.find((c: any) => c.text.includes('Soil analysis indicates 15% acidity'));
    expect(foundComment).toBeDefined();
  });

  it('POST /api/national/ftwg/sessions/:id/vote: records member vote (FAVOR); increments tally; blocks duplicate (409)', async () => {
    // First member votes FAVOR
    const res1 = await api('post', `/national/ftwg/sessions/${createdSessionId}/vote`, 'FTWG_CHAIR')
      .send({
        vote: 'FAVOR',
        comment: 'Demand aggregation and carry-over deduction methodology is sound.'
      })
      .expect(200);

    expect(res1.body.inFavor).toBe(1);
    expect(res1.body.opposed).toBe(0);
    expect(res1.body.voted).toBe(true);
    expect(res1.body.myVote).toBe('FAVOR');
    expect(res1.body.message).toContain('Vote [FAVOR] successfully recorded');

    // Duplicate vote by same member blocked (409)
    await api('post', `/national/ftwg/sessions/${createdSessionId}/vote`, 'FTWG_CHAIR')
      .send({
        vote: 'FAVOR',
        comment: 'Attempting duplicate vote'
      })
      .expect(409);

    // Second member votes FAVOR
    const res2 = await api('post', `/national/ftwg/sessions/${createdSessionId}/vote`, 'FTWG_MEMBER')
      .send({
        vote: 'FAVOR',
        comment: 'Agronomic schedule aligns with rainfall outlook.'
      })
      .expect(200);

    expect(res2.body.inFavor).toBe(2);
  });

  it('POST /api/national/ftwg/sessions/:id/vote: non-FTWG user cannot vote (403)', async () => {
    await api('post', `/national/ftwg/sessions/${createdSessionId}/vote`, 'AMHARA')
      .send({ vote: 'OPPOSE' })
      .expect(403);
  });

  it('POST /api/national/ftwg/sessions/:id/close: closes voting, evaluates consensus, and locks subsequent votes', async () => {
    // FTWG Chair closes session
    const closeRes = await api('post', `/national/ftwg/sessions/${createdSessionId}/close`, 'FTWG_CHAIR')
      .expect(200);

    expect(closeRes.body.status).toBe('CLOSED');
    expect(closeRes.body.closedAt).toBeDefined();
    // 2 inFavor > 0 opposed -> consensus reached
    expect(closeRes.body.decision).toContain('CONSENSUS_REACHED: national demand endorsed');

    // Subsequent vote on closed session blocked (409)
    await api('post', `/national/ftwg/sessions/${createdSessionId}/vote`, 'FTWG_CHAIR')
      .send({ vote: 'FAVOR' })
      .expect(409);

    // Closing already-closed session blocked (409)
    await api('post', `/national/ftwg/sessions/${createdSessionId}/close`, 'FTWG_CHAIR')
      .expect(409);

    // Verify audit record
    const audit = await ds.getRepository(AuditLog).findOne({
      where: { action: 'CONSENSUS_VOTE_CLOSED', target: createdSessionId }
    });
    expect(audit).toBeDefined();
  });

  it('GET /api/national/ftwg/sessions/:id/minutes: returns complete agenda, vote breakdown, and action items in JSON & text formats', async () => {
    // JSON minutes
    const jsonRes = await api('get', `/national/ftwg/sessions/${createdSessionId}/minutes`, 'FTWG_CHAIR').expect(200);
    const m = jsonRes.body;

    expect(m.sessionId).toBe(createdSessionId);
    expect(m.status).toBe('CLOSED');
    expect(m.agenda).toContain('Review gross national demand');
    expect(m.tally.inFavor).toBe(2);
    expect(m.tally.opposed).toBe(0);
    expect(m.votes).toHaveLength(2);
    expect(m.actionItems).toHaveLength(1);
    expect(m.actionItems[0].status).toBe('COMPLETED');
    expect(m.decision).toContain('CONSENSUS_REACHED');
    expect(m.text).toBeDefined();

    // Plain text minutes
    const textRes = await api('get', `/national/ftwg/sessions/${createdSessionId}/minutes?format=text`, 'FTWG_CHAIR').expect(200);
    expect(textRes.headers['content-type']).toContain('text/plain');
    expect(textRes.text).toContain(`MINUTES - ${m.title}`);
    expect(textRes.text).toContain('Vote tally: In favour 2 | Opposed 0 | Abstain 0');
    expect(textRes.text).toContain('Decision: CONSENSUS_REACHED');
    expect(textRes.text).toContain('Action items:');
  });
});
