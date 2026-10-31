import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, LessThan, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { OtpCode } from './entities/otp-code.entity';
import { RevokedToken } from './entities/revoked-token.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { SessionsService } from '../users/sessions.service';
import { OutboxService } from '../outbox/outbox.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Role } from '../../common/constants/permissions';
import { AppError, Errors } from '../../common/utils/errors';
import { randomDigits } from '../../common/utils/helpers';
import { HotStateService } from '../logistics/jobs/hot-state.service';
import { ChangePinDto, LoginDto, MfaVerifyDto, OtpRequestDto, OtpVerifyDto } from './dto/auth.dto';
import { REALTIME_TICKET_AUDIENCE, REALTIME_TICKET_TTL_SECONDS, RealtimeTicketDto } from './realtime-ticket';

const OTP_TTL_MIN = 5;
const MAX_OTP_ATTEMPTS = 5;
const LOCKOUT_FAILURES = 5;
const LOCKOUT_MS = 15 * 60e3;
/** Audience of the short-lived token that links the password step to the one-time-code step (never an API token). */
export const MFA_AUDIENCE = 'efmis-mfa';
const MFA_TTL_SECONDS = OTP_TTL_MIN * 60;
/** Holding any of these makes a role privileged regardless of MFA_ROLES (administration of users, roles or units). */
const ADMIN_PERMISSIONS = ['users:manage', 'roles:manage', 'units:manage'];

/**
 * Authentication (REQ-1.7-001): credentials, Fayda ID + OTP, phone + OTP, demo persona login; privileged roles add a
 * one-time code after the password (MFA); every token belongs to a server-side session (SessionsService).
 *
 * Each way of proving identity verifies the user and then calls completeSignIn(), the single place where role checks,
 * MFA and session creation happen. A government identity provider (OAuth 2.0 / OpenID Connect, decision 7) is added
 * as one more such method, without touching sessions, MFA or the clients.
 */
@Injectable()
export class AuthService {

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    @InjectRepository(OtpCode) private readonly otps: Repository<OtpCode>,
    @InjectRepository(RevokedToken) private readonly revoked: Repository<RevokedToken>,
    private readonly hot: HotStateService,
    private readonly sessions: SessionsService,
    private readonly outbox: OutboxService,
    @InjectDataSource() private readonly ds: DataSource
  ) {}

  /** Brute-force guard per identifier, shared by every API instance through Redis (memory fallback without Redis). */
  private async guard(key: string) {
    const f = await this.hot.getJson<{ count: number; at: number }>(`auth:fail:${key}`);
    if (f && f.count >= LOCKOUT_FAILURES && Date.now() - f.at < LOCKOUT_MS) throw Errors.tooMany('Too many failed attempts. Try again in 15 minutes.');
  }

  private async fail(key: string) {
    const k = `auth:fail:${key}`;
    const f = (await this.hot.getJson<{ count: number; at: number }>(k)) || { count: 0, at: 0 };
    await this.hot.setJson(k, { count: f.count + 1, at: Date.now() }, Math.ceil(LOCKOUT_MS / 1000));
  }

  private async clearFailures(key: string) {
    await this.hot.del(`auth:fail:${key}`);
  }

  /**
   * Audit a refused sign-in (auditor dashboard, REQ-1.7-002): against the account when one matched (so it appears in
   * that user's trail and unit), else against what was typed. Never records the password or code.
   */
  private async signInFailed(u: User | null, identifier: string, method: string, reason: string, ctx: RequestContext) {
    const typed = identifier.slice(0, 160);
    // role: the base (system) role, as for every other entry
    const role = u ? await this.users.roleInfo(u.role) : null;
    const actor = u ? { id: u.id, name: u.fullName, role: role?.baseRole || u.role, adminUnitId: u.adminUnitId } : { name: typed, role: 'ANONYMOUS' };
    await this.audit.record(actor, 'LOGIN_FAILED', u?.id ?? typed, { method, reason }, ctx);
  }

  /** guard(), auditing the attempt when the identifier is locked out. */
  private async guardAudited(key: string, u: User | null, identifier: string, method: string, ctx: RequestContext) {
    try {
      await this.guard(key);
    } catch (e) {
      await this.signInFailed(u, identifier, method, 'LOCKED_OUT', ctx);
      throw e;
    }
  }

  /** Privileged = listed in MFA_ROLES (base role or role id), or able to administer users, roles or units. */
  mfaRequired(user: AuthUser): boolean {
    const roles = this.config.get<string[]>('mfaRoles') ?? [];
    return roles.includes(user.role) || (!!user.roleId && roles.includes(user.roleId)) || ADMIN_PERMISSIONS.some(p => user.permissions?.includes(p as never));
  }

  /**
   * Last step of every sign-in method. Privileged users get a one-time-code challenge after their password (and may
   * not use a code-only method: a code alone is one factor); everyone else gets a session.
   */
  private async completeSignIn(u: User, method: string, ctx: RequestContext) {
    const user = await this.users.authUserFor(u);
    const refuse = async (code: string, message: string) => {
      await this.signInFailed(u, u.id, method, code, ctx);
      return new AppError(403, code, message);
    };
    if (!user.permissions?.length && !u.mustChangePassword) throw await refuse('ROLE_INACTIVE', 'Your role is inactive or has no permissions. Contact the administrator.');
    if ((user.role === Role.UNION || user.role === Role.PC) && !this.config.get<boolean>('unionPcLoginEnabled')) {
      throw await refuse('LOGIN_DISABLED', 'Web sign-in for union and cooperative accounts is not enabled yet.');
    }
    if (method !== 'DEMO_PERSONA' && this.mfaRequired(user)) {
      if (method !== 'PASSWORD') {
        throw await refuse('MFA_PASSWORD_REQUIRED', 'This account signs in with its password followed by a one-time code.');
      }
      return this.mfaChallenge(u, user, ctx);
    }
    return this.startSession(u, user, method, ctx);
  }

  private async startSession(u: User, user: AuthUser, method: string, ctx: RequestContext) {
    const jti = crypto.randomUUID();
    const token = await this.jwt.signAsync({ sub: u.id, role: u.role, jti });
    const { exp } = this.jwt.decode(token) as { exp: number };
    const { ended } = await this.sessions.create(jti, u.id, method, new Date(exp * 1000), ctx);
    await this.users.repo.update({ id: u.id }, { lastLoginAt: new Date() });
    await this.audit.record(user, 'LOGIN', u.id, { method, ...(ended.length ? { sessionsEndedByLimit: ended.length } : {}) }, { ...ctx, sessionId: jti });
    const role = await this.users.roleInfo(u.role);
    return { token, tokenType: 'Bearer', expiresAt: new Date(exp * 1000).toISOString(), user: { ...user, roleLevel: role?.level } };
  }

  /** Sends a one-time code (SMS to the user's phone, else e-mail) and returns the token that links it to this sign-in. */
  private async mfaChallenge(u: User, user: AuthUser, ctx: RequestContext) {
    const code = randomDigits(6);
    const to = u.phone ? { channel: 'SMS' as const, address: u.phone } : { channel: 'EMAIL' as const, address: u.email };
    await this.ds.transaction(async m => {
      await m.getRepository(OtpCode).insert({ channel: 'MFA', identifier: u.id, codeHash: bcrypt.hashSync(code, 8), expiresAt: new Date(Date.now() + MFA_TTL_SECONDS * 1000) });
      if (to.address) {
        await this.outbox.enqueue({
          channel: to.channel,
          payload: { kind: 'SIGN_IN_CODE', to: [to.address], title: 'EFMIS sign-in code', message: `Your EFMIS sign-in code is ${code}. It expires in ${OTP_TTL_MIN} minutes. Never share it.` }
        }, m);
      }
    });
    await this.audit.record(user, 'LOGIN_MFA_CHALLENGE', u.id, { channel: to.channel }, ctx);
    const mfaToken = await this.jwt.signAsync({ sub: u.id }, { audience: MFA_AUDIENCE, expiresIn: MFA_TTL_SECONDS });
    const masked = to.channel === 'SMS' ? `${to.address!.slice(0, 4)}****${to.address!.slice(-2)}` : to.address?.replace(/^(.).*(@.*)$/, '$1***$2');
    return {
      mfaRequired: true as const, mfaToken, channel: to.channel, deliveredTo: masked, expiresInSeconds: MFA_TTL_SECONDS,
      ...(this.config.get<boolean>('demoMode') ? { devOtp: code, note: 'DEMO_MODE: code returned because no SMS/e-mail gateway is configured' } : {})
    };
  }

  private async mfaUser(mfaToken: string): Promise<User> {
    let sub: string;
    try {
      sub = (await this.jwt.verifyAsync<{ sub: string }>(mfaToken, { audience: MFA_AUDIENCE })).sub;
    } catch {
      throw new AppError(401, 'MFA_EXPIRED', 'The sign-in step expired. Enter your password again.');
    }
    const u = await this.users.findWithSecrets({ id: sub });
    if (!u) throw Errors.unauthorized('Account not found or deactivated');
    return u;
  }

  /** Second step for privileged users: the one-time code completes the sign-in. */
  async verifyMfa(dto: MfaVerifyDto, ctx: RequestContext) {
    const u = await this.mfaUser(dto.mfaToken);
    const key = `mfa:${u.id}`;
    await this.guardAudited(key, u, u.id, 'MFA', ctx);
    const row = await this.otps.findOne({ where: { channel: 'MFA', identifier: u.id, used: false }, order: { id: 'DESC' } });
    if (!row || row.expiresAt < new Date() || row.attempts >= MAX_OTP_ATTEMPTS) {
      await this.fail(key);
      await this.signInFailed(u, u.id, 'MFA', 'CODE_EXPIRED', ctx);
      throw new AppError(401, 'OTP_INVALID', 'The code expired. Request a new code.');
    }
    if (!bcrypt.compareSync(dto.otp, row.codeHash)) {
      await this.otps.increment({ id: row.id }, 'attempts', 1);
      await this.fail(key);
      await this.signInFailed(u, u.id, 'MFA', 'WRONG_CODE', ctx);
      throw new AppError(401, 'OTP_INVALID', 'Incorrect code');
    }
    await this.otps.update({ id: row.id }, { used: true });
    await this.clearFailures(key);
    const user = await this.users.authUserFor(u);
    return this.startSession(u, user, 'PASSWORD+OTP', ctx);
  }

  /** New code for a pending sign-in (the previous one stops working: only the latest unused code is checked). */
  async resendMfa(mfaToken: string, ctx: RequestContext) {
    const u = await this.mfaUser(mfaToken);
    await this.guard(`mfa:${u.id}`);
    return this.mfaChallenge(u, await this.users.authUserFor(u), ctx);
  }

  /**
   * Short-lived ticket for the realtime socket. It carries the session's jti, so signing the session out also
   * invalidates any ticket issued from it.
   */
  async realtimeTicket(user: AuthUser): Promise<RealtimeTicketDto> {
    const ticket = await this.jwt.signAsync(
      { sub: user.id, role: user.role, jti: user.jti },
      { audience: REALTIME_TICKET_AUDIENCE, expiresIn: REALTIME_TICKET_TTL_SECONDS }
    );
    const { exp } = this.jwt.decode(ticket) as { exp: number };
    return { ticket, expiresAt: new Date(exp * 1000).toISOString() };
  }

  async login(dto: LoginDto, ctx: RequestContext) {
    if (!dto.email && !dto.phone) throw Errors.badRequest('email or phone is required');
    const identifier = (dto.email || dto.phone)!;
    const key = `pw:${identifier}`;
    const u = await this.users.findWithSecrets(dto.email ? { email: dto.email } : { phone: dto.phone });
    await this.guardAudited(key, u, identifier, 'PASSWORD', ctx);
    if (!u || !bcrypt.compareSync(dto.password, u.passwordHash)) {
      await this.fail(key);
      await this.signInFailed(u, identifier, 'PASSWORD', u ? 'WRONG_PASSWORD' : 'UNKNOWN_ACCOUNT', ctx);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email/phone or password');
    }
    await this.clearFailures(key);
    return this.completeSignIn(u, 'PASSWORD', ctx);
  }

  async requestOtp(dto: OtpRequestDto) {
    const u = await this.users.findWithSecrets(dto.channel === 'FAYDA' ? { faydaId: dto.identifier } : { phone: dto.identifier });
    const code = randomDigits(6);
    // Same response whether or not the account exists (no user enumeration), except devOtp in demo mode.
    if (u) {
      await this.otps.insert({ channel: dto.channel, identifier: dto.identifier, codeHash: bcrypt.hashSync(code, 8), expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60e3) });
    }
    const demo = this.config.get<boolean>('demoMode');
    return {
      sent: true, channel: dto.channel, expiresInSeconds: OTP_TTL_MIN * 60,
      deliveredTo: u?.phone ? `${u.phone.slice(0, 4)}****${u.phone.slice(-2)}` : undefined,
      ...(demo ? { devOtp: u ? code : null, note: 'DEMO_MODE: OTP returned because no SMS gateway is configured' } : {})
    };
  }

  async verifyOtp(dto: OtpVerifyDto, ctx: RequestContext) {
    const key = `otp:${dto.identifier}`;
    const method = dto.channel === 'FAYDA' ? 'FAYDA_OTP' : 'PHONE_OTP';
    const u = await this.users.findWithSecrets(dto.channel === 'FAYDA' ? { faydaId: dto.identifier } : { phone: dto.identifier });
    await this.guardAudited(key, u, dto.identifier, method, ctx);
    const row = await this.otps.findOne({ where: { channel: dto.channel, identifier: dto.identifier, used: false }, order: { id: 'DESC' } });
    if (!row || row.expiresAt < new Date() || row.attempts >= MAX_OTP_ATTEMPTS) {
      await this.fail(key);
      await this.signInFailed(u, dto.identifier, method, 'CODE_EXPIRED', ctx);
      throw new AppError(401, 'OTP_INVALID', 'OTP expired or invalid. Request a new code.');
    }
    if (!bcrypt.compareSync(dto.otp, row.codeHash)) {
      await this.otps.increment({ id: row.id }, 'attempts', 1);
      await this.fail(key);
      await this.signInFailed(u, dto.identifier, method, 'WRONG_CODE', ctx);
      throw new AppError(401, 'OTP_INVALID', 'Incorrect OTP code');
    }
    await this.otps.update({ id: row.id }, { used: true });
    if (!u) throw Errors.unauthorized('Account not found or deactivated');
    await this.clearFailures(key);
    return this.completeSignIn(u, method, ctx);
  }

  /** 1-click persona login (LoginPage). DEMO_MODE only. */
  async demoLogin(role: string, ctx: RequestContext) {
    if (!this.config.get<boolean>('demoMode')) throw Errors.forbidden('Demo login is disabled');
    const u = await this.users.repo.findOne({ where: { role: role.toUpperCase(), active: true }, order: { id: 'ASC' } });
    if (!u) throw Errors.notFound(`Demo user for role ${role}`);
    return this.completeSignIn(u, 'DEMO_PERSONA', ctx);
  }

  async changePin(user: AuthUser, dto: ChangePinDto, ctx: RequestContext) {
    const u = await this.users.findWithSecrets({ id: user.id });
    if (!u || !bcrypt.compareSync(dto.currentPassword, u.passwordHash)) throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    await this.users.repo.update({ id: user.id }, { pinHash: bcrypt.hashSync(dto.newPin, 10) });
    await this.audit.record(user, 'ESIGNATURE_PIN_CHANGED', user.id, null, ctx);
    return { updated: true };
  }

  async logout(user: AuthUser, ctx: RequestContext) {
    if (user.jti) await this.sessions.revokeOwn(user.id, user.jti, 'LOGOUT');
    await this.audit.record(user, 'LOGOUT', user.id, null, ctx);
    return { signedOut: true, message: 'You have been securely signed out of EFMIS.' };
  }

  /** Housekeeping used by the scheduler. */
  async purgeExpired() {
    await this.revoked.delete({ expiresAt: LessThan(new Date()) });
    await this.sessions.purge();
    await this.otps.delete({ expiresAt: LessThan(new Date(Date.now() - 864e5)) });
  }
}
