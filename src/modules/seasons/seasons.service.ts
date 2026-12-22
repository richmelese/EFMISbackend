import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { stamp } from '../../common/utils/helpers';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { ActivateSeasonDto, CreateSeasonDto, SeasonDto, UpdateSeasonDto } from './dto/season.dto';
import { Season } from './entities/season.entity';
import { recommendedApplicationEndsOn, seasonFromName, seasonMetrics, seasonSeedFor } from './season-calendar';

@Injectable()
export class SeasonsService {
  constructor(
    @InjectRepository(Season) private readonly repo: Repository<Season>,
    @Optional() @InjectDataSource() private readonly ds?: DataSource,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly settings?: SettingsService
  ) {}

  private r(m?: EntityManager) {
    return m ? m.getRepository(Season) : this.repo;
  }

  private async tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
    if (this.ds) return this.ds.transaction(fn);
    return fn(this.repo.manager);
  }

  current(m?: EntityManager): Promise<Season | null> {
    return this.r(m).findOne({ where: { isCurrent: true } });
  }

  async byId(id: string, m?: EntityManager): Promise<Season> {
    const s = await this.r(m).findOne({ where: { id } });
    if (!s) throw Errors.notFound(`Season ${id} not found`);
    return s;
  }

  byName(name: string, m?: EntityManager): Promise<Season | null> {
    return this.r(m).findOne({ where: { name } });
  }

  list(m?: EntityManager): Promise<Season[]> {
    return this.r(m).find({ order: { startsOn: 'DESC' } });
  }

  private async usedSeasonKeys(m?: EntityManager): Promise<Set<string>> {
    const runner = m ?? this.ds ?? this.repo.manager;
    const out = new Set<string>();
    const queries = [
      `SELECT DISTINCT season_id AS k FROM demand_submissions`,
      `SELECT DISTINCT season_id AS k FROM demand_packages`,
      `SELECT DISTINCT season AS k FROM quota_runs`,
      `SELECT DISTINCT season AS k FROM quota_allocations`,
      `SELECT DISTINCT season AS k FROM demand_documents`
    ];
    for (const sql of queries) {
      try {
        const rows = (await runner.query(sql)) as Array<{ k: string | null }>;
        for (const r of rows) if (r.k) out.add(r.k);
      } catch {
        // Ignore if an optional table hasn't been created in isolated tests
      }
    }
    return out;
  }

  async listDtos(): Promise<SeasonDto[]> {
    const [rows, used] = await Promise.all([this.list(), this.usedSeasonKeys()]);
    return rows.map((s) => this.toDto(s, !s.isCurrent && s.status === 'PLANNING' && !used.has(s.id) && !used.has(s.name)));
  }

  async dtoById(id: string): Promise<SeasonDto> {
    const [s, used] = await Promise.all([this.byId(id), this.usedSeasonKeys()]);
    return this.toDto(s, !s.isCurrent && s.status === 'PLANNING' && !used.has(s.id) && !used.has(s.name));
  }

  private validateDates(startsOn: string, endsOn: string, collectionDeadline: string, applicationEndsOn: string | null) {
    if (endsOn < startsOn) {
      throw Errors.unprocessable('End date cannot be before start date', [{ field: 'endsOn', message: 'Must be on or after start date' }]);
    }
    if (collectionDeadline < startsOn) {
      throw Errors.unprocessable('Collection deadline cannot be before start date', [
        { field: 'collectionDeadline', message: 'Must be on or after start date' }
      ]);
    }
    if (applicationEndsOn && applicationEndsOn < startsOn) {
      throw Errors.unprocessable('Fertilizer application period cannot end before the season starts', [
        { field: 'applicationEndsOn', message: 'Must be on or after start date' }
      ]);
    }
    if (applicationEndsOn && applicationEndsOn > endsOn) {
      throw Errors.unprocessable('Fertilizer application period cannot end after the season ends', [
        { field: 'applicationEndsOn', message: 'Must be on or before end date' }
      ]);
    }
  }

  private async syncMetadata(m: EntityManager, actor: string) {
    if (!this.settings) return;
    const all = await m.getRepository(Season).find({ order: { startsOn: 'DESC' } });
    const current = all.find((x) => x.isCurrent);
    const meta = (await this.settings.get<Record<string, unknown>>('systemMetadata', {}, m)) ?? {};
    await this.settings.set(
      'systemMetadata',
      {
        ...meta,
        ...(current ? { currentSeason: current.name } : {}),
        seasons: all.map((x) => x.name)
      },
      actor,
      m
    );
  }

  async makeCurrent(name: string, m: EntityManager, closePrevious = false): Promise<Season> {
    const repo = m.getRepository(Season);
    let s = await repo.findOne({ where: { name } });
    if (!s) {
      const seed = seasonFromName(name);
      if (!seed) throw Errors.badRequest(`Unknown season "${name}" — expected e.g. "Meher 2026", "Belg 2026", "Irrigation 2026-27"`);
      s = (await repo.findOne({ where: { id: seed.id } })) ?? repo.create({ ...seed, status: 'PLANNING', isCurrent: false });
    }
    if (!s.isCurrent) {
      if (closePrevious) {
        await repo.update({ isCurrent: true }, { isCurrent: false, status: 'CLOSED', closedAt: new Date() });
      } else {
        await repo.update({ isCurrent: true }, { isCurrent: false });
      }
      s.isCurrent = true;
    }
    if (s.status === 'PLANNING' || s.status === 'ON_HOLD' || s.status === 'CLOSED') {
      s.status = 'OPEN';
      s.holdReason = null;
      s.heldAt = null;
      s.closedAt = null;
    }
    return repo.save(s);
  }

  async create(user: AuthUser, dto: CreateSeasonDto, ctx: RequestContext): Promise<SeasonDto> {
    const seed = seasonSeedFor(dto.type, dto.year, dto.name);
    const startsOn = (dto.startsOn ?? seed.startsOn).slice(0, 10);
    const endsOn = (dto.endsOn ?? seed.endsOn).slice(0, 10);
    const collectionDeadline = (dto.collectionDeadline ?? seed.collectionDeadline).slice(0, 10);
    const applicationEndsOn = (dto.applicationEndsOn ?? recommendedApplicationEndsOn(seed.type, startsOn, endsOn)).slice(0, 10);
    this.validateDates(startsOn, endsOn, collectionDeadline, applicationEndsOn);

    const saved = await this.tx(async (m) => {
      const repo = m.getRepository(Season);
      const clashId = await repo.findOne({ where: { id: seed.id } });
      if (clashId) throw Errors.conflict(`Season ${seed.id} (${clashId.name}) already exists`, { field: 'year' });
      const clashName = await repo.findOne({ where: { name: seed.name } });
      if (clashName) throw Errors.conflict(`A season named "${seed.name}" already exists`, { field: 'name' });

      const created = await repo.save(
        repo.create({
          id: seed.id,
          name: seed.name,
          type: seed.type,
          year: seed.year,
          startsOn,
          endsOn,
          collectionDeadline,
          applicationEndsOn,
          status: 'PLANNING',
          isCurrent: false
        })
      );
      await this.syncMetadata(m, user.name);
      if (this.audit) {
        await this.audit.record(
          user,
          'SEASON_CREATED',
          created.id,
          { new: { name: created.name, startsOn, collectionDeadline, applicationEndsOn, endsOn, status: created.status }, reason: dto.justification || 'Created season' },
          ctx,
          m
        );
      }
      return created;
    });
    return this.toDto(saved, true);
  }

  async update(user: AuthUser, id: string, dto: UpdateSeasonDto, ctx: RequestContext): Promise<SeasonDto> {
    const updated = await this.tx(async (m) => {
      const repo = m.getRepository(Season);
      const s = await this.byId(id, m);
      const before = {
        name: s.name,
        startsOn: s.startsOn,
        endsOn: s.endsOn,
        collectionDeadline: s.collectionDeadline,
        applicationEndsOn: s.applicationEndsOn ?? null
      };
      const name = dto.name?.trim() || s.name;
      if (name !== s.name) {
        const clash = await repo.findOne({ where: { name } });
        if (clash && clash.id !== s.id) throw Errors.conflict(`A season named "${name}" already exists`, { field: 'name' });
      }
      const startsOn = (dto.startsOn ?? s.startsOn).slice(0, 10);
      const endsOn = (dto.endsOn ?? s.endsOn).slice(0, 10);
      const collectionDeadline = (dto.collectionDeadline ?? s.collectionDeadline).slice(0, 10);
      // Omitted: keep the stored date (older seasons stay without one and keep the fixed day counts)
      const applicationEndsOn = dto.applicationEndsOn ? dto.applicationEndsOn.slice(0, 10) : (s.applicationEndsOn ?? null);
      this.validateDates(startsOn, endsOn, collectionDeadline, applicationEndsOn);

      s.name = name;
      s.startsOn = startsOn;
      s.endsOn = endsOn;
      s.collectionDeadline = collectionDeadline;
      s.applicationEndsOn = applicationEndsOn;
      const saved = await repo.save(s);
      await this.syncMetadata(m, user.name);
      if (this.audit) {
        await this.audit.record(
          user,
          'SEASON_UPDATED',
          s.id,
          { old: before, new: { name, startsOn, endsOn, collectionDeadline, applicationEndsOn }, reason: dto.justification },
          ctx,
          m
        );
      }
      return saved;
    });
    return this.dtoById(updated.id);
  }

  async activate(user: AuthUser, id: string, dto: ActivateSeasonDto, ctx: RequestContext): Promise<SeasonDto> {
    await this.tx(async (m) => {
      const prev = await this.current(m);
      const target = await this.byId(id, m);
      await this.makeCurrent(target.name, m, Boolean(dto.closePrevious));
      await this.syncMetadata(m, user.name);
      if (this.audit) {
        await this.audit.record(
          user,
          'SEASON_ACTIVATED',
          target.id,
          {
            old: prev ? { id: prev.id, name: prev.name, status: prev.status } : null,
            new: { id: target.id, name: target.name, status: 'OPEN', closePrevious: Boolean(dto.closePrevious) },
            reason: dto.justification
          },
          ctx,
          m
        );
      }
    });
    return this.dtoById(id);
  }

  async hold(user: AuthUser, id: string, reason: string, ctx: RequestContext): Promise<SeasonDto> {
    await this.tx(async (m) => {
      const s = await this.byId(id, m);
      if (s.status === 'CLOSED') throw Errors.conflict(`Cannot put CLOSED season ${s.name} on hold`);
      if (s.status === 'ON_HOLD') throw Errors.conflict(`Season ${s.name} is already ON_HOLD`);
      const before = s.status;
      await m.getRepository(Season).update({ id: s.id }, { status: 'ON_HOLD', holdReason: reason, heldAt: new Date() });
      if (this.audit) {
        await this.audit.record(user, 'SEASON_HELD', s.id, { old: { status: before }, new: { status: 'ON_HOLD' }, reason }, ctx, m);
      }
    });
    return this.dtoById(id);
  }

  async resume(user: AuthUser, id: string, justification: string, ctx: RequestContext): Promise<SeasonDto> {
    await this.tx(async (m) => {
      const s = await this.byId(id, m);
      if (s.status !== 'ON_HOLD' && s.status !== 'CLOSED') {
        throw Errors.conflict(`Season ${s.name} is ${s.status} and does not need resuming`);
      }
      const before = s.status;
      await m.getRepository(Season).update({ id: s.id }, { status: 'OPEN', holdReason: null, heldAt: null, closedAt: null });
      if (this.audit) {
        await this.audit.record(user, 'SEASON_RESUMED', s.id, { old: { status: before }, new: { status: 'OPEN' }, reason: justification }, ctx, m);
      }
    });
    return this.dtoById(id);
  }

  async close(user: AuthUser, id: string, justification: string, ctx: RequestContext): Promise<SeasonDto> {
    await this.tx(async (m) => {
      const s = await this.byId(id, m);
      if (s.isCurrent) {
        throw Errors.conflict(`Cannot close the active current season (${s.name}). Activate the next season first.`);
      }
      if (s.status === 'CLOSED') return;
      const before = s.status;
      await m.getRepository(Season).update({ id: s.id }, { status: 'CLOSED', closedAt: new Date() });
      if (this.audit) {
        await this.audit.record(user, 'SEASON_CLOSED', s.id, { old: { status: before }, new: { status: 'CLOSED' }, reason: justification }, ctx, m);
      }
    });
    return this.dtoById(id);
  }

  async remove(user: AuthUser, id: string, ctx: RequestContext): Promise<{ deleted: true; id: string }> {
    await this.tx(async (m) => {
      const s = await this.byId(id, m);
      if (s.isCurrent) throw Errors.conflict('Cannot delete the active current season');
      if (s.status !== 'PLANNING') {
        throw Errors.conflict(`Only unused PLANNING seasons can be deleted (${s.name} is ${s.status}). Close it instead.`);
      }
      const used = await this.usedSeasonKeys(m);
      if (used.has(s.id) || used.has(s.name)) {
        throw Errors.conflict(`Season ${s.name} already has demand or quota records and cannot be deleted. Close it instead.`);
      }
      await m.getRepository(Season).delete({ id: s.id });
      await this.syncMetadata(m, user.name);
      if (this.audit) {
        await this.audit.record(user, 'SEASON_DELETED', s.id, { old: { name: s.name, status: s.status } }, ctx, m);
      }
    });
    return { deleted: true, id };
  }

  toDto(s: Season, canDelete = false): SeasonDto {
    const m = seasonMetrics(s);
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      year: s.year,
      startsOn: s.startsOn,
      endsOn: s.endsOn,
      collectionDeadline: s.collectionDeadline,
      applicationEndsOn: s.applicationEndsOn ?? null,
      recommendedApplicationEndsOn: recommendedApplicationEndsOn(s.type, s.startsOn, s.endsOn),
      status: s.status,
      isCurrent: s.isCurrent,
      holdReason: s.holdReason ?? null,
      heldAt: stamp(s.heldAt),
      closedAt: stamp(s.closedAt),
      dayOfSeason: m.dayOfSeason,
      daysToDeadline: m.daysToDeadline,
      daysToEnd: m.daysToEnd,
      phase: m.phase,
      canDelete
    };
  }
}
