import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { assertInScope, assertUnitVisible } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { FertilizerType } from '../admin-units/entities/fertilizer-type.entity';
import { AuditService } from '../audit/audit.service';
import { Crop } from './entities/crop.entity';
import { CropBody, FertilizerBody, FertilizerCreateBody } from './dto/agronomy.dto';
import { DEFAULT_SOIL_PROFILE, parseSoilProfile, SoilProfileView } from './soil-profile';

const CACHE_MS = 30_000;
const MAX_RATE_QTL = 20;

export interface SoilOverride {
  unitId: string;
  unitName: string;
  profile: SoilProfileView;
  updatedAt: string | null;
}

const slug = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

@Injectable()
export class AgronomyService {
  private cropCache: { at: number; rows: Crop[] } | null = null;
  private fertCache: { at: number; rows: FertilizerType[] } | null = null;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Crop) private readonly crops: Repository<Crop>,
    @InjectRepository(FertilizerType) private readonly fertilizers: Repository<FertilizerType>,
    private readonly units: AdminUnitsService,
    private readonly audit: AuditService
  ) {}

  private clearCache() {
    this.cropCache = null;
    this.fertCache = null;
  }

  // ---------------------------------------------------------------- crops

  /** Active crops, kept in memory for 30 s (the recommendation reads them on every preview). */
  async activeCrops(): Promise<Crop[]> {
    if (this.cropCache && Date.now() - this.cropCache.at < CACHE_MS) return this.cropCache.rows;
    const rows = await this.crops.find({ where: { active: true }, order: { sort: 'ASC', name: 'ASC' } });
    this.cropCache = { at: Date.now(), rows };
    return rows;
  }

  listCrops(all: boolean): Promise<Crop[]> {
    return all ? this.crops.find({ order: { sort: 'ASC', name: 'ASC' } }) : this.activeCrops();
  }

  private async cleanRates(rates: Record<string, number> | undefined, field: string): Promise<Record<string, number> | undefined> {
    if (!rates) return undefined;
    const codes = new Set((await this.fertilizers.find()).map((f) => f.code));
    const out: Record<string, number> = {};
    for (const [code, value] of Object.entries(rates)) {
      if (!codes.has(code)) throw Errors.unprocessable(`Unknown fertilizer type ${code}`, [{ field, message: `Unknown fertilizer type ${code}` }]);
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > MAX_RATE_QTL) throw Errors.unprocessable(`${code} must be between 0 and ${MAX_RATE_QTL} quintals per hectare`, [{ field, message: `${code}: 0–${MAX_RATE_QTL}` }]);
      out[code] = Math.round(n * 100) / 100;
    }
    return out;
  }

  async createCrop(actor: AuthUser, dto: CropBody, ctx: RequestContext): Promise<Crop> {
    const name = dto.name?.trim();
    if (!name) throw Errors.unprocessable('A crop needs a name', [{ field: 'name', message: 'Required' }]);
    const id = slug(name);
    if (!id) throw Errors.unprocessable('The name needs letters or numbers', [{ field: 'name', message: 'Invalid name' }]);
    if (await this.crops.findOne({ where: [{ id }, { name }] })) throw Errors.conflict(`A crop called ${name} already exists`, { field: 'name' });
    const crop = this.crops.create({
      id,
      name,
      nameAm: dto.nameAm?.trim() || null,
      nameOm: dto.nameOm?.trim() || null,
      isLegume: !!dto.isLegume,
      nitrogenCreditPct: dto.nitrogenCreditPct ?? 0,
      active: true,
      sort: dto.sort ?? 100,
      rates: (await this.cleanRates(dto.rates, 'rates')) ?? {},
      maxRates: (await this.cleanRates(dto.maxRates, 'maxRates')) ?? {}
    });
    await this.crops.save(crop);
    this.clearCache();
    await this.audit.record(actor, 'CROP_CREATED', id, { new: { name, rates: crop.rates } }, ctx);
    return crop;
  }

  async updateCrop(actor: AuthUser, id: string, dto: CropBody, ctx: RequestContext): Promise<Crop> {
    const crop = await this.crops.findOneBy({ id });
    if (!crop) throw Errors.notFound(`Crop ${id} not found`);
    const before = { name: crop.name, active: crop.active, rates: crop.rates };
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw Errors.unprocessable('A crop needs a name', [{ field: 'name', message: 'Required' }]);
      const clash = await this.crops.findOneBy({ name });
      if (clash && clash.id !== id) throw Errors.conflict(`A crop called ${name} already exists`, { field: 'name' });
      crop.name = name;
    }
    if (dto.nameAm !== undefined) crop.nameAm = dto.nameAm?.trim() || null;
    if (dto.nameOm !== undefined) crop.nameOm = dto.nameOm?.trim() || null;
    if (dto.isLegume !== undefined) crop.isLegume = dto.isLegume;
    if (dto.nitrogenCreditPct !== undefined) crop.nitrogenCreditPct = dto.nitrogenCreditPct;
    if (dto.active !== undefined) crop.active = dto.active;
    if (dto.sort !== undefined) crop.sort = dto.sort;
    if (dto.rates !== undefined) crop.rates = (await this.cleanRates(dto.rates, 'rates'))!;
    if (dto.maxRates !== undefined) crop.maxRates = (await this.cleanRates(dto.maxRates, 'maxRates'))!;
    await this.crops.save(crop);
    this.clearCache();
    await this.audit.record(actor, 'CROP_UPDATED', id, { old: before, new: { name: crop.name, active: crop.active, rates: crop.rates } }, ctx);
    return crop;
  }

  // ---------------------------------------------------------- fertilizers

  async activeFertilizers(): Promise<FertilizerType[]> {
    if (this.fertCache && Date.now() - this.fertCache.at < CACHE_MS) return this.fertCache.rows;
    const rows = await this.fertilizers.find({ where: { active: true }, order: { sort: 'ASC', code: 'ASC' } });
    this.fertCache = { at: Date.now(), rows };
    return rows;
  }

  listFertilizers(all: boolean): Promise<FertilizerType[]> {
    return all ? this.fertilizers.find({ order: { sort: 'ASC', code: 'ASC' } }) : this.activeFertilizers();
  }

  async createFertilizer(actor: AuthUser, dto: FertilizerCreateBody, ctx: RequestContext): Promise<FertilizerType> {
    const code = dto.code.trim().toUpperCase();
    if (await this.fertilizers.findOneBy({ code })) throw Errors.conflict(`Fertilizer ${code} already exists`, { field: 'code' });
    const price = dto.priceEtbPerQtl !== undefined && dto.priceEtbPerQtl !== null ? Math.round(Number(dto.priceEtbPerQtl) * 100) / 100 : null;
    const row = this.fertilizers.create({
      code,
      name: dto.name.trim(),
      unit: dto.unit?.trim() || 'Quintals',
      color: dto.color?.trim() || null,
      description: dto.description?.trim() || null,
      priceEtbPerQtl: price,
      active: true,
      builtIn: false,
      sort: dto.sort ?? 100
    });
    await this.fertilizers.save(row);
    this.clearCache();
    await this.audit.record(actor, 'FERTILIZER_CREATED', code, { new: { code, name: row.name, priceEtbPerQtl: row.priceEtbPerQtl } }, ctx);
    return row;
  }

  async updateFertilizer(actor: AuthUser, code: string, dto: FertilizerBody, ctx: RequestContext): Promise<FertilizerType> {
    const row = await this.fertilizers.findOneBy({ code });
    if (!row) throw Errors.notFound(`Fertilizer ${code} not found`);
    if (dto.active === false && row.builtIn) throw Errors.unprocessable(`${code} is a core fertilizer and cannot be switched off`);
    const before = { name: row.name, active: row.active, priceEtbPerQtl: row.priceEtbPerQtl };
    if (dto.name !== undefined) row.name = dto.name.trim();
    if (dto.unit !== undefined) row.unit = dto.unit?.trim() || null;
    if (dto.color !== undefined) row.color = dto.color?.trim() || null;
    if (dto.description !== undefined) row.description = dto.description?.trim() || null;
    if (dto.priceEtbPerQtl !== undefined) {
      row.priceEtbPerQtl = dto.priceEtbPerQtl === null ? null : Math.round(Number(dto.priceEtbPerQtl) * 100) / 100;
    }
    if (dto.sort !== undefined) row.sort = dto.sort;
    if (dto.active !== undefined) row.active = dto.active;
    await this.fertilizers.save(row);
    this.clearCache();
    await this.audit.record(actor, 'FERTILIZER_UPDATED', code, { old: before, new: { name: row.name, active: row.active, priceEtbPerQtl: row.priceEtbPerQtl } }, ctx);
    return row;
  }

  // ---------------------------------------------------------------- soil

  /** The closest soil profile set on this unit or any unit above it (the unit's own wins). */
  async soilFor(unitId: string): Promise<SoilOverride | null> {
    const [row] = (await this.ds.query(
      `SELECT p.unit_id, a.name, p.profile, p.updated_at
       FROM admin_unit_soil_profiles p JOIN admin_units a ON a.id = p.unit_id
       WHERE a.path @> (SELECT path FROM admin_units WHERE id = $1)
       ORDER BY nlevel(a.path) DESC LIMIT 1`,
      [unitId]
    )) as Array<{ unit_id: string; name: string; profile: SoilProfileView; updated_at: Date }>;
    return row ? { unitId: row.unit_id, unitName: row.name, profile: row.profile, updatedAt: new Date(row.updated_at).toISOString() } : null;
  }

  async soilList(): Promise<Array<{ unitId: string; unitName: string; unitType: string; updatedAt: string }>> {
    const rows = (await this.ds.query(
      `SELECT p.unit_id, a.name, a.type, p.updated_at FROM admin_unit_soil_profiles p JOIN admin_units a ON a.id = p.unit_id
       ORDER BY nlevel(a.path), a.name`
    )) as Array<{ unit_id: string; name: string; type: string; updated_at: Date }>;
    return rows.map((r) => ({ unitId: r.unit_id, unitName: r.name, unitType: r.type, updatedAt: new Date(r.updated_at).toISOString() }));
  }

  async soilGet(user: AuthUser, unitId: string) {
    const unit = await this.units.byId(unitId);
    assertUnitVisible(user, await this.units.unitRef(unit));
    const found = await this.soilFor(unitId);
    const own = found && found.unitId === unitId ? { ...found.profile, updatedAt: found.updatedAt } : null;
    return {
      own,
      effective: found
        ? {
            profile: { ...found.profile, updatedAt: found.updatedAt },
            source: 'ADMIN_PROFILE' as const,
            inheritedFrom: found.unitId === unitId ? null : { unitId: found.unitId, unitName: found.unitName }
          }
        : { profile: { ...DEFAULT_SOIL_PROFILE, updatedAt: null }, source: 'DEFAULT' as const, inheritedFrom: null }
    };
  }

  /** Stored soil answers depend on the profiles above them, so they are dropped when a profile changes. */
  private async dropSoilCache(unitId: string) {
    await this.ds.query(
      `DELETE FROM nsis_soil_cache
       WHERE unit_id LIKE 'COORD\\_%'
          OR unit_id IN (SELECT a.id FROM admin_units a WHERE a.path <@ (SELECT path FROM admin_units WHERE id = $1))`,
      [unitId]
    );
  }

  async soilUpload(actor: AuthUser, unitId: string, text: string, dryRun: boolean, ctx: RequestContext) {
    const unit = await this.units.byId(unitId);
    assertInScope(actor, await this.units.unitRef(unit), 'unit');
    if (unit.type === 'COUNTRY') throw Errors.unprocessable('Set the soil profile on a region, zone, woreda or kebele');
    const { profile, warnings } = parseSoilProfile(text);
    if (!dryRun) {
      await this.ds.transaction(async (m) => {
        await m.query(
          `INSERT INTO admin_unit_soil_profiles (unit_id, profile, updated_by) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (unit_id) DO UPDATE SET profile = EXCLUDED.profile, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [unitId, JSON.stringify(profile), actor.id]
        );
        await this.audit.record(actor, 'UNIT_SOIL_PROFILE_SET', unitId, { new: profile }, { ...ctx, unitId }, m);
      });
      await this.dropSoilCache(unitId);
    }
    return { dryRun, applied: !dryRun, unitId, unitName: unit.name, profile: { ...profile, updatedAt: null }, warnings };
  }

  async soilRemove(actor: AuthUser, unitId: string, ctx: RequestContext) {
    const unit = await this.units.byId(unitId);
    assertInScope(actor, await this.units.unitRef(unit), 'unit');
    let removed = false;
    await this.ds.transaction(async (m) => {
      const res = (await m.query(`DELETE FROM admin_unit_soil_profiles WHERE unit_id = $1 RETURNING unit_id`, [unitId])) as unknown[];
      removed = res.length > 0;
      if (removed) await this.audit.record(actor, 'UNIT_SOIL_PROFILE_REMOVED', unitId, null, { ...ctx, unitId }, m);
    });
    if (removed) await this.dropSoilCache(unitId);
    return { id: unitId, removed };
  }
}
