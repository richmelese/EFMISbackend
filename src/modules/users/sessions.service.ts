import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { RequestContext } from '../../common/types/auth-user';
import { AppError } from '../../common/utils/errors';
import { UserSession } from './entities/user-session.entity';

/** Only one activity write per session per this many milliseconds (the idle check needs minutes, not seconds). */
const TOUCH_EVERY_MS = 30_000;
/** Ended sessions are kept this long for "my sessions" / support, then purged (the audit log keeps sign-ins for good). */
const KEEP_ENDED_DAYS = 90;

export interface SessionView {
  id: string;
  method: string;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

/**
 * Server-side sessions (REQ-1.7-001): every token belongs to a session row, so sessions can be listed, limited per
 * user, ended one by one and timed out after inactivity. Owner of `user_sessions`.
 */
@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(UserSession) private readonly repo: Repository<UserSession>,
    private readonly config: ConfigService
  ) {}

  private get idleMs() {
    return this.config.get<number>('sessionIdleMinutes', 15) * 60_000;
  }

  /** Active = not revoked, not expired and used within the idle window. */
  private activeWhere(userId: string) {
    return { userId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()), lastActivityAt: MoreThan(new Date(Date.now() - this.idleMs)) };
  }

  /** Opens a session; when the user is at the limit, their least recently used sessions end (SESSION_LIMIT). */
  async create(id: string, userId: string, method: string, expiresAt: Date, ctx: RequestContext): Promise<{ ended: string[] }> {
    const max = Math.max(1, this.config.get<number>('sessionMaxPerUser', 3));
    const active = await this.repo.find({ where: this.activeWhere(userId), order: { lastActivityAt: 'ASC' } });
    const ended = active.slice(0, Math.max(0, active.length - (max - 1))).map(s => s.id);
    if (ended.length) await this.revoke(ended, 'SESSION_LIMIT');
    const now = new Date();
    await this.repo.insert({
      id, userId, method, createdAt: now, lastActivityAt: now, expiresAt,
      ip: ctx.ip?.slice(0, 60) ?? null, userAgent: ctx.userAgent?.slice(0, 300) ?? null
    });
    return { ended };
  }

  /**
   * Request-time check: 401 when the session is unknown, ended or idle too long (an idle session is ended on the spot).
   * `activity` = the request is a user action (state change or activity ping) and extends the idle window.
   */
  async check(id: string, activity: boolean): Promise<void> {
    const s = await this.repo.findOne({ where: { id } });
    if (!s || s.revokedAt) throw new AppError(401, 'TOKEN_REVOKED', 'Session has been signed out');
    const now = Date.now();
    if (now - s.lastActivityAt.getTime() > this.idleMs) {
      await this.revoke([id], 'IDLE');
      const minutes = this.config.get<number>('sessionIdleMinutes', 15);
      throw new AppError(401, 'SESSION_IDLE', `Signed out after ${minutes} minutes without activity. Please sign in again.`);
    }
    if (activity && now - s.lastActivityAt.getTime() > TOUCH_EVERY_MS) {
      await this.repo.update({ id, revokedAt: IsNull() }, { lastActivityAt: new Date() });
    }
  }

  /** Socket check: the session behind a realtime ticket must still be active (no activity recorded). */
  async isActive(id: string | undefined): Promise<boolean> {
    if (!id) return false;
    const s = await this.repo.findOne({ where: { id } });
    return !!s && !s.revokedAt && s.expiresAt.getTime() > Date.now() && Date.now() - s.lastActivityAt.getTime() <= this.idleMs;
  }

  async lastActivity(id: string): Promise<{ lastActivityAt: string; idleMinutes: number; expiresAt: string } | null> {
    const s = await this.repo.findOne({ where: { id } });
    if (!s) return null;
    return { lastActivityAt: s.lastActivityAt.toISOString(), idleMinutes: this.config.get<number>('sessionIdleMinutes', 15), expiresAt: s.expiresAt.toISOString() };
  }

  async listActive(userId: string, currentId?: string): Promise<SessionView[]> {
    const rows = await this.repo.find({ where: this.activeWhere(userId), order: { lastActivityAt: 'DESC' } });
    return rows.map(s => ({
      id: s.id, method: s.method, createdAt: s.createdAt.toISOString(), lastActivityAt: s.lastActivityAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(), ip: s.ip, userAgent: s.userAgent, current: s.id === currentId
    }));
  }

  /** Ends one of the user's own sessions; false when it is not theirs or already ended. */
  async revokeOwn(userId: string, id: string, reason = 'REVOKED_BY_USER'): Promise<boolean> {
    const r = await this.repo.update({ id, userId, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: reason });
    return !!r.affected;
  }

  async revoke(ids: string[], reason: string): Promise<void> {
    for (const id of ids) await this.repo.update({ id, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: reason });
  }

  /** Ends every session of a user (optionally keeping one); returns how many ended. */
  async revokeAllForUser(userId: string, reason: string, exceptId?: string, m?: EntityManager): Promise<number> {
    const qb = (m ?? this.repo.manager).createQueryBuilder().update(UserSession).set({ revokedAt: () => 'now()', revokedReason: reason })
      .where('user_id = :userId AND revoked_at IS NULL', { userId });
    if (exceptId) qb.andWhere('id <> :exceptId', { exceptId });
    return (await qb.execute()).affected ?? 0;
  }

  /** Housekeeping: drop sessions ended or expired long ago. */
  async purge(): Promise<void> {
    await this.repo.delete({ expiresAt: LessThan(new Date(Date.now() - KEEP_ENDED_DAYS * 864e5)) });
  }
}
