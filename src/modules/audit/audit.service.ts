import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, DataSource, EntityManager, MoreThan, SelectQueryBuilder } from 'typeorm';
import { AuditLog } from './entities/audit-log.entity';
import { nowStamp, sha256 } from '../../common/utils/helpers';
import { applySearch } from '../../common/utils/query-filters';
import { pageParams } from '../../common/utils/pagination';
import { assertInScope, scopeCondition } from '../../common/utils/scope';
import { Errors } from '../../common/utils/errors';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { AuditDashboardDto, AuditEntryDto, AuditFilterDto, AuditPageDto } from './dto/audit.dto';

const GENESIS = 'sha256:' + '0'.repeat(64);
const CHAIN_LOCK = 4_242_001; // pg advisory lock key serialising chain appends
/** Hash layout written by record(); version 1 rows (before unit / old / new values) are still verified as they were. */
const HASH_VERSION = 2;

/** Changes to who may do what and where: users, roles and permissions, the unit tree, system configuration. */
export const PRIVILEGED_ACTIONS = ['USER\\_%', 'ROLE\\_%', 'UNIT\\_%', 'UNITS\\_%', 'SYSTEM_CONFIGURATION_CHANGED'];
export const FAILED_SIGN_IN = 'LOGIN_FAILED';

/**
 * Old / new values as field → value. Some writers record a single value (the workflow engine: old / new status);
 * it is shown as one field, "value", so every reader can list the changes the same way. Stored rows are unchanged.
 */
const asValues = (v: unknown): Record<string, unknown> | null =>
  v === null || v === undefined ? null : isPlainObject(v) ? (v as Record<string, unknown>) : { value: v };

export interface Actor {
  id?: string | null;
  name?: string;
  role?: string;
  /** The actor's unit: where the action happened unless the context names another unit */
  adminUnitId?: string | null;
}

export interface AuditContext extends RequestContext {
  timestamp?: string;
  /** Unit the action happened in (the changed unit, the changed user's unit, a farmer's kebele). Default: the actor's unit. */
  unitId?: string | null;
}

/** Internal lookups by other modules (they apply their own scope to the target first). */
export interface AuditQuery {
  user?: string;
  action?: string;
  target?: string;
  role?: string;
  from?: string;
  to?: string;
  q?: string;
  limit?: number;
}

type Values = Record<string, unknown> | null;

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const json = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v));
const parse = (s: string | null): unknown => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
/** A date alone means the whole day. */
const endOf = (to: string) => (to.length === 10 ? `${to} 23:59:59` : to);

/** Immutable, hash-chained audit trail (REQ-1.7-002). */
@Injectable()
export class AuditService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  private canonical(e: Partial<AuditLog>): string {
    const v1 = [e.id, e.timestamp, e.userId, e.userName, e.role, e.action, e.target, e.details, e.source, e.ip, e.prevHash];
    return JSON.stringify(e.hashVersion === HASH_VERSION ? [...v1, e.unitId, e.oldValues, e.newValues, e.hashVersion] : v1);
  }

  /**
   * Append an entry. Pass `manager` when inside a transaction so the audit row commits atomically with the change.
   * details typically carries { old, new, reason, ... }: `old` and `new` are stored as the entry's structured old /
   * new values, the rest as details. `ctx.unitId` names the unit the action happened in (default: the actor's unit).
   */
  async record(actor: Actor | null, action: string, target: string | null, details: unknown = null, ctx: AuditContext = {}, manager?: EntityManager): Promise<AuditLog> {
    let oldValues: unknown = null;
    let newValues: unknown = null;
    let rest: unknown = details;
    if (isPlainObject(details) && ('old' in details || 'new' in details)) {
      const { old, new: next, ...others } = details;
      oldValues = old;
      newValues = next;
      rest = Object.keys(others).length ? others : null;
    }
    const work = async (m: EntityManager) => {
      await m.query('SELECT pg_advisory_xact_lock($1)', [CHAIN_LOCK]);
      const last = await m.getRepository(AuditLog).find({ order: { seq: 'DESC' }, take: 1 });
      const nextSeq = (last[0]?.seq ?? 0) + 1;
      const entry: Partial<AuditLog> = {
        id: `AUD-${89000 + nextSeq}`,
        timestamp: ctx.timestamp || nowStamp(),
        userId: actor?.id || null,
        userName: actor?.name || 'system',
        role: actor?.role || 'SYSTEM',
        action,
        target: target ?? null,
        details: json(rest),
        source: ctx.source || 'API',
        ip: ctx.ip || null,
        sessionId: ctx.sessionId || null,
        unitId: (ctx.unitId !== undefined ? ctx.unitId : actor?.adminUnitId) ?? null,
        oldValues: json(oldValues),
        newValues: json(newValues),
        hashVersion: HASH_VERSION,
        prevHash: last[0]?.hash || GENESIS
      };
      entry.hash = 'sha256:' + sha256(this.canonical(entry));
      return m.getRepository(AuditLog).save(entry as AuditLog);
    };
    return manager ? work(manager) : this.ds.transaction(work);
  }

  toFrontend(r: AuditLog, unitNames: Map<string, string> = new Map()): AuditEntryDto {
    let details = parse(r.details);
    let oldValues = parse(r.oldValues) as Values;
    let newValues = parse(r.newValues) as Values;
    // Entries written before Stage D kept old / new inside details: show them the same way.
    if (r.hashVersion !== HASH_VERSION && isPlainObject(details) && ('old' in details || 'new' in details)) {
      const { old, new: next, ...rest } = details;
      oldValues = isPlainObject(old) ? old : null;
      newValues = isPlainObject(next) ? next : null;
      details = Object.keys(rest).length ? rest : null;
    }
    return {
      id: r.id, timestamp: r.timestamp, userId: r.userId, user: r.userName, role: r.role, action: r.action, target: r.target,
      unitId: r.unitId ?? null, unitName: (r.unitId && unitNames.get(r.unitId)) || null,
      oldValues: asValues(oldValues), newValues: asValues(newValues), details, source: r.source, ip: r.ip, hash: r.hash
    };
  }

  private async unitNames(rows: AuditLog[]): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map(r => r.unitId).filter((id): id is string => !!id))];
    if (!ids.length) return new Map();
    const units: Array<{ id: string; name: string }> = await this.ds.query('SELECT id, name FROM admin_units WHERE id = ANY($1)', [ids]);
    return new Map(units.map(u => [u.id, u.name]));
  }

  private async present(rows: AuditLog[]): Promise<AuditEntryDto[]> {
    const names = await this.unitNames(rows);
    return rows.map(r => this.toFrontend(r, names));
  }

  /** Entries about one record, for that record's history (the caller checks the record's scope). */
  async list(q: AuditQuery = {}) {
    const qb = this.ds.getRepository(AuditLog).createQueryBuilder('a');
    applySearch(qb, ['a.userName'], q.user, 'userq');
    if (q.action) qb.andWhere('a.action = :action', { action: q.action });
    if (q.target) qb.andWhere('a.target = :target', { target: q.target });
    if (q.role) qb.andWhere('a.role = :role', { role: q.role });
    if (q.from) qb.andWhere('a.timestamp >= :from', { from: q.from });
    if (q.to) qb.andWhere('a.timestamp <= :to', { to: endOf(q.to) });
    applySearch(qb, ['a.action', 'a.target', 'a.userName'], q.q);
    const rows = await qb.orderBy('a.seq', 'DESC').take(Math.min(Number(q.limit) || 500, 5000)).getMany();
    return this.present(rows);
  }

  /**
   * Entries the user may see that match the filters. National roles see the whole trail; anyone else holding
   * audit:read sees the entries of their own unit and the units below it (entries without a unit are national).
   */
  private async filtered(user: AuthUser, f: AuditFilterDto): Promise<SelectQueryBuilder<AuditLog>> {
    const qb = this.ds.getRepository(AuditLog).createQueryBuilder('a');
    const s = scopeCondition(user, 'a', 'unitId');
    qb.where(s.sql, s.params);
    if (f.unitId) {
      const [unit] = await this.ds.query('SELECT id, path::text AS path FROM admin_units WHERE id = $1', [f.unitId]);
      if (!unit) throw Errors.notFound('Unit');
      assertInScope(user, { path: unit.path }, 'unit');
      if (f.includeSubunits === 'false') qb.andWhere('a.unitId = :unitId', { unitId: f.unitId });
      else qb.andWhere('a.unitId IN (SELECT fu.id FROM admin_units fu WHERE fu.path <@ (SELECT fp.path FROM admin_units fp WHERE fp.id = :unitId))', { unitId: f.unitId });
    }
    if (f.userId) qb.andWhere('a.userId = :userId', { userId: f.userId });
    applySearch(qb, ['a.userName'], f.user, 'userq');
    const actions = (f.action ?? '').split(',').map(a => a.trim()).filter(Boolean);
    if (actions.length) qb.andWhere('a.action IN (:...actions)', { actions });
    if (f.target) qb.andWhere('a.target = :target', { target: f.target });
    if (f.role) qb.andWhere('a.role = :role', { role: f.role });
    if (f.source) qb.andWhere('a.source = :source', { source: f.source });
    if (f.from) qb.andWhere('a.timestamp >= :from', { from: f.from });
    if (f.to) qb.andWhere('a.timestamp <= :to', { to: endOf(f.to) });
    applySearch(qb, ['a.action', 'a.target', 'a.userName'], f.q);
    return qb;
  }

  async search(user: AuthUser, q: AuditFilterDto & { page?: number; pageSize?: number }): Promise<AuditPageDto> {
    const { page, pageSize, skip, take } = pageParams(q);
    const qb = await this.filtered(user, q);
    const [rows, total] = await qb.orderBy('a.seq', 'DESC').skip(skip).take(take).getManyAndCount();
    return { items: await this.present(rows), total, page, pageSize };
  }

  /** Entries for an export, newest first; refuses (422) rather than silently cutting a larger result. */
  async forExport(user: AuthUser, f: AuditFilterDto, limit: number): Promise<AuditEntryDto[]> {
    const qb = await this.filtered(user, f);
    const total = await qb.getCount();
    if (total > limit) throw Errors.unprocessable(`The export would contain ${total} entries; the limit is ${limit}. Narrow the filters (e.g. a shorter date range).`, { total, limit });
    return this.present(await qb.orderBy('a.seq', 'DESC').getMany());
  }

  /** Action names present in the trail (filter list). */
  async actions(): Promise<string[]> {
    const rows: Array<{ action: string }> = await this.ds.query('SELECT DISTINCT action FROM audit_log ORDER BY action');
    return rows.map(r => r.action);
  }

  /** Auditor dashboard: activity per day and action, privileged changes and failed sign-ins in a period. */
  async dashboard(user: AuthUser, q: { from?: string; to?: string }): Promise<AuditDashboardDto> {
    const to = q.to || nowStamp().slice(0, 10);
    const from = q.from || nowStamp(new Date(Date.now() - 29 * 864e5)).slice(0, 10);
    const period = () => this.filtered(user, { from, to });
    const privileged = (qb: SelectQueryBuilder<AuditLog>) =>
      qb.andWhere(new Brackets(w => PRIVILEGED_ACTIONS.forEach((p, i) => w.orWhere(`a.action LIKE :priv${i}`, { [`priv${i}`]: p }))));

    const totals = await (await period())
      .select('COUNT(*)', 'entries')
      .addSelect('COUNT(DISTINCT a.userId)', 'users')
      .addSelect(`COUNT(*) FILTER (WHERE a.action = '${FAILED_SIGN_IN}')`, 'failed')
      .addSelect(`COUNT(*) FILTER (WHERE a.action = 'DATA_EXPORT')`, 'exports')
      .getRawOne<{ entries: string; users: string; failed: string; exports: string }>();
    const privilegedCount = await privileged(await period()).getCount();

    const days = await (await period())
      .select('LEFT(a.timestamp, 10)', 'day')
      .addSelect('COUNT(*)', 'total')
      .addSelect(`COUNT(*) FILTER (WHERE a.action = '${FAILED_SIGN_IN}')`, 'failed')
      .groupBy('day').orderBy('day').getRawMany<{ day: string; total: string; failed: string }>();
    const privilegedDays = await privileged(await period())
      .select('LEFT(a.timestamp, 10)', 'day').addSelect('COUNT(*)', 'n')
      .groupBy('day').getRawMany<{ day: string; n: string }>();
    const privByDay = new Map(privilegedDays.map(d => [d.day, Number(d.n)]));

    const byAction = await (await period())
      .select('a.action', 'key').addSelect('COUNT(*)', 'count')
      .groupBy('a.action').orderBy('COUNT(*)', 'DESC').addOrderBy('a.action').limit(12)
      .getRawMany<{ key: string; count: string }>();

    const recent = await privileged(await period()).orderBy('a.seq', 'DESC').take(10).getMany();

    const failedAccounts = await (await period())
      .andWhere('a.action = :failed', { failed: FAILED_SIGN_IN })
      .select('a.target', 'account').addSelect('MAX(a.userName)', 'name')
      .addSelect('COUNT(*)', 'count').addSelect('MAX(a.timestamp)', 'lastAt')
      .groupBy('a.target').orderBy('COUNT(*)', 'DESC').addOrderBy('MAX(a.timestamp)', 'DESC').limit(10)
      .getRawMany<{ account: string; name: string; count: string; lastAt: string }>();

    return {
      from, to,
      totals: {
        entries: Number(totals?.entries ?? 0), users: Number(totals?.users ?? 0), privileged: privilegedCount,
        failedSignIns: Number(totals?.failed ?? 0), exports: Number(totals?.exports ?? 0)
      },
      byDay: days.map(d => ({ day: d.day, total: Number(d.total), privileged: privByDay.get(d.day) ?? 0, failedSignIns: Number(d.failed) })),
      byAction: byAction.map(a => ({ key: a.key, count: Number(a.count) })),
      recentPrivileged: await this.present(recent),
      failedSignInAccounts: failedAccounts.map(a => ({ account: a.account, name: a.name, count: Number(a.count), lastAt: a.lastAt }))
    };
  }

  /** Walk the chain in bounded batches (the log is append-only and unbounded, so never load it all at once); report the first broken link. */
  async verifyChain() {
    const BATCH = 5_000;
    const repo = this.ds.getRepository(AuditLog);
    const entries = await repo.count();
    let prev = GENESIS;
    let lastSeq = 0;
    for (;;) {
      const batch = await repo.find({ where: { seq: MoreThan(lastSeq) }, order: { seq: 'ASC' }, take: BATCH });
      if (!batch.length) break;
      for (const r of batch) {
        if (r.prevHash !== prev) return { valid: false, entries, brokenAt: r.id, reason: 'prev_hash mismatch' };
        if ('sha256:' + sha256(this.canonical(r)) !== r.hash) return { valid: false, entries, brokenAt: r.id, reason: 'hash mismatch (entry altered)' };
        prev = r.hash;
      }
      lastSeq = batch[batch.length - 1].seq;
      if (batch.length < BATCH) break;
    }
    return { valid: true, entries, headHash: prev };
  }
}
