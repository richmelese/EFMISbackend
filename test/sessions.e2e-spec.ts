// Phase 1 Stage C: one-time code after the password for privileged roles (MFA), server-side sessions with an
// inactivity timeout, a concurrent-session limit and "my sessions" (REQ-1.7-001).
import { DataSource } from 'typeorm';
import { DEMO_PASSWORD } from '../src/database/seeds/seed.service';
import { SEED_USERS, startTestApi, TestApi } from './helpers/e2e';

describe('Sign-in security: MFA and sessions (e2e)', () => {
  let t: TestApi;
  let ds: DataSource;
  let admin: string;

  const login = (email: string) => t.call('post', '/auth/login').send({ email, password: DEMO_PASSWORD });
  const me = (token: string) => t.call('get', '/auth/me', token);
  const session = async (token: string) => {
    const jti = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).jti as string;
    return (await ds.query(`SELECT * FROM user_sessions WHERE id = $1`, [jti]))[0];
  };
  const ageSession = (token: string, minutes: number) =>
    session(token).then(s => ds.query(`UPDATE user_sessions SET last_activity_at = now() - ($2 || ' minutes')::interval WHERE id = $1`, [s.id, minutes]));

  beforeAll(async () => {
    t = await startTestApi();
    ds = t.app.get(DataSource);
    admin = await t.loginAs('ADMIN');
  });

  afterAll(async () => {
    await t?.close();
  });

  describe('one-time code for privileged roles', () => {
    it('asks an administrator for a code after the password and sends it by SMS', async () => {
      const r = await login(SEED_USERS.ADMIN);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ mfaRequired: true, channel: 'SMS', deliveredTo: '0911****01', expiresInSeconds: 300 });
      expect(r.body.token).toBeUndefined();
      expect(r.body.devOtp).toMatch(/^\d{6}$/);
      const [sms] = await ds.query(`SELECT payload FROM outbox_messages WHERE channel = 'SMS' AND payload->>'kind' = 'SIGN_IN_CODE' ORDER BY created_at DESC LIMIT 1`);
      expect(sms.payload.to).toEqual(['0911000001']);
      expect(sms.payload.message).toContain(r.body.devOtp);
      // the pending-step token is not an API token
      expect((await me(r.body.mfaToken)).body.error.code).toBe('MFA_REQUIRED');
    });

    it('refuses a wrong code, accepts the right one and records the method', async () => {
      const r = await login(SEED_USERS.ADMIN);
      const wrong = r.body.devOtp === '000000' ? '111111' : '000000';
      expect((await t.call('post', '/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, otp: wrong })).body.error.code).toBe('OTP_INVALID');
      const ok = await t.call('post', '/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, otp: r.body.devOtp });
      expect(ok.status).toBe(200);
      expect(ok.body.user.role).toBe('ADMIN');
      expect((await session(ok.body.token)).method).toBe('PASSWORD+OTP');
      expect((await me(ok.body.token)).status).toBe(200);
    });

    it('a resent code replaces the previous one', async () => {
      const r = await login(SEED_USERS.ADMIN);
      const again = await t.call('post', '/auth/mfa/resend').send({ mfaToken: r.body.mfaToken });
      expect(again.body.mfaRequired).toBe(true);
      if (again.body.devOtp !== r.body.devOtp) {
        expect((await t.call('post', '/auth/mfa/verify').send({ mfaToken: again.body.mfaToken, otp: r.body.devOtp })).status).toBe(401);
      }
      expect((await t.call('post', '/auth/mfa/verify').send({ mfaToken: again.body.mfaToken, otp: again.body.devOtp })).status).toBe(200);
    });

    it('does not let a privileged account sign in with a code alone', async () => {
      const otp = await t.call('post', '/auth/otp/request').send({ channel: 'PHONE', identifier: '0911234567' });
      const r = await t.call('post', '/auth/otp/verify').send({ channel: 'PHONE', identifier: '0911234567', otp: otp.body.devOtp });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('MFA_PASSWORD_REQUIRED');
    });

    it('field roles sign in with the password alone', async () => {
      const r = await login(SEED_USERS.ADAMA_WOREDA);
      expect(r.body.token).toBeTruthy();
      expect(r.body.mfaRequired).toBeUndefined();
    });

    it('a custom role that can administer users needs the code too', async () => {
      await t.call('post', '/roles', admin).send({ id: 'WOREDA_USER_ADMIN', name: 'Woreda user admin', baseRole: 'WOREDA', permissions: ['users:manage', 'farmers:read'] }).expect(201);
      await t.call('post', '/users', admin)
        .send({ name: 'Woreda User Admin', email: 'wua@efmis.test', role: 'WOREDA_USER_ADMIN', adminUnitId: 'WOR-OR-ADAMA', password: DEMO_PASSWORD, mustChangePassword: false })
        .expect(201);
      expect((await login('wua@efmis.test')).body.mfaRequired).toBe(true);
    });
  });

  describe('sessions', () => {
    it('signs out after the idle period', async () => {
      const token = await t.loginAsUser(SEED_USERS.LUME_WOREDA);
      await ageSession(token, 16);
      const r = await me(token);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('SESSION_IDLE');
      expect((await session(token)).revoked_reason).toBe('IDLE');
    });

    it('reads do not count as activity; the activity ping and changes do', async () => {
      const token = await t.loginAsUser(SEED_USERS.LUME_WOREDA);
      await ageSession(token, 10);
      const before = (await session(token)).last_activity_at;
      expect((await me(token)).status).toBe(200);
      expect((await session(token)).last_activity_at).toEqual(before);
      const ping = await t.call('post', '/auth/sessions/current/activity', token);
      expect(ping.status).toBe(200);
      expect(ping.body.idleMinutes).toBe(15);
      expect(new Date((await session(token)).last_activity_at).getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it('keeps at most three sessions per user, ending the least recently used', async () => {
      const tokens: string[] = [];
      for (let i = 0; i < 4; i++) tokens.push(await t.loginAsUser(SEED_USERS.KOKA_KEBELE));
      expect((await me(tokens[0])).body.error.code).toBe('TOKEN_REVOKED');
      expect((await session(tokens[0])).revoked_reason).toBe('SESSION_LIMIT');
      const list = await t.call('get', '/auth/sessions', tokens[3]);
      expect(list.body).toHaveLength(3);
      expect(list.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    });

    it('lets a user end one session, or all others', async () => {
      const a = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
      const b = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
      const c = await t.loginAsUser(SEED_USERS.WONJI_KEBELE);
      const bId = (await session(b)).id;
      expect((await t.call('delete', `/auth/sessions/${bId}`, a)).status).toBe(200);
      expect((await me(b)).status).toBe(401);
      expect((await t.call('delete', `/auth/sessions/${(await session(a)).id}`, await t.loginAsUser(SEED_USERS.ADAMA_WOREDA))).status).toBe(404);
      expect((await t.call('post', '/auth/sessions/revoke-others', a)).body).toEqual({ ended: 1 });
      expect((await me(c)).status).toBe(401);
      expect((await me(a)).status).toBe(200);
    });

    it('sign-out and administrator actions end the session rows', async () => {
      const token = await t.loginAsUser(SEED_USERS.DA_KOKA);
      expect((await t.call('post', '/auth/logout', token)).status).toBe(200);
      expect((await session(token)).revoked_reason).toBe('LOGOUT');

      const other = await t.loginAsUser(SEED_USERS.DA_WONJI);
      const id = (await ds.query(`SELECT id FROM users WHERE email = $1`, [SEED_USERS.DA_WONJI]))[0].id;
      expect((await t.call('post', `/users/${id}/revoke-sessions`, admin)).status).toBe(200);
      expect((await session(other)).revoked_reason).toBe('REVOKED_BY_ADMIN');
      expect((await me(other)).status).toBe(401);
    });
  });
});
