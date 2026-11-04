import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { Brackets, DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { Farmer } from './entities/farmer.entity';
import { Farm } from './entities/farm.entity';
import { FarmerDemand } from './entities/farmer-demand.entity';
import { RecommendationService } from '../demand/recommendation.service';
import { DemandSubmission, submissionId } from '../demand/entities/demand-submission.entity';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { Season } from '../seasons/entities/season.entity';
import {
  DeleteFarmerDto, FarmerLookupDto, FarmInputDto, ListFarmersQueryDto, RegisterFarmerDto, RemoveFarmDto, SyncFarmersDto, UpdateFarmDto, UpdateFarmerDto
} from './dto/farmer.dto';
import { ExistingFarmerDto, FarmerLookupResultDto, FarmerViewDto, FarmViewDto, FaydaPersonDto } from './dto/farmer-view.dto';
import { RULES } from '../../common/constants/rules';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { nowStamp, parseStamp, round, sha256, stamp, today } from '../../common/utils/helpers';
import { assertInScope, inScope, scopeCondition, UnitRef } from '../../common/utils/scope';
import { AuditService } from '../audit/audit.service';
import { WorkflowService } from '../workflow/workflow.service';
import { FAYDA_MESSAGES, FaydaRecord } from '../external/connectors/types';
import { FarmerVerificationService } from './verification.service';
import { ageGroupFromDob, ATI_MESSAGES, NO_FAYDA_MESSAGE, normalizeFaydaId } from './verification-rules';
import { HierarchyService } from '../admin-units/hierarchy.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { DomainEvents } from '../../common/events';
import { FarmerDeleted } from './events/farmer-deleted.event';

export interface QualityFlag {
  code: string;
  severity: 'WARNING' | 'BLOCKING';
  type?: string;
  message: string;
}

/** Records in these approval levels can still be edited by the DA. */
export const EDITABLE_LEVELS = ['Pending Kebele Review', 'Returned for Revision', 'Rejected by Kebele'];
export const PENDING_KEBELE = 'Pending Kebele Review';
/** Requests not yet decided: deleted together with their farmer. */
const OPEN_REQUEST_STATUSES = ['DRAFT', 'SUBMITTED', 'REVISION_REQUESTED'];

/** pg advisory lock keys serialising Farm ID (FARM-YYYY-XXXXX) and plot ID (PLOT-YYYY-XXXXX) allocation. */
const FARM_ID_LOCK = 4_242_101;
const PLOT_ID_LOCK = 4_242_102;

/** `maxFarmSizeHa` setting: default and per-region (or city administration) maximum of a farmer's total area. */
interface MaxFarmSize {
  default: number;
  byRegion?: Record<string, number>;
}

/** Where a kebele sits: the legacy chain columns farmers still carry, filled from the unit tree. */
interface KebelePlace {
  unitId: string;
  path: string;
  regionId: string;
  zoneId: string | null;
  woredaId: string;
  region: string;
  zone: string | null;
  woreda: string;
  kebele: string;
}

const flattenValidation = (e: ValidationError, prefix = ''): Array<{ field: string; message: string }> => {
  const field = prefix ? `${prefix}.${e.property}` : e.property;
  return Object.values(e.constraints || {}).map(message => ({ field, message })).concat((e.children || []).flatMap(c => flattenValidation(c, field)));
};

/**
 * Irrigation from the single-farm registration fields: `irrigationType` is one of River / Dam / Well / Other (with an
 * optional `detail`), or a free-text source ("River / Canal", "Koka Dam Pump") that is classified and kept as the detail.
 */
export function irrigationOf(access?: boolean, type?: string, detail?: string): Pick<Farm, 'irrigation' | 'irrigationType' | 'irrigationDetail'> {
  if (!access) return { irrigation: false, irrigationType: null, irrigationDetail: null };
  const text = (type || '').trim();
  const known = ['River', 'Dam', 'Well', 'Other'].find(t => t.toLowerCase() === text.toLowerCase());
  if (known) return { irrigation: true, irrigationType: known, irrigationDetail: detail?.trim().slice(0, 120) || null };
  const kind = /river|canal|stream/i.test(text) ? 'River' : /dam/i.test(text) ? 'Dam' : /well|borehole/i.test(text) ? 'Well' : 'Other';
  return { irrigation: true, irrigationType: kind, irrigationDetail: text ? text.slice(0, 120) : null };
}

/** What a lookup shows of a Fayda record (data minimisation: no place of birth, father's name or marital status). */
const faydaView = (r: FaydaRecord): FaydaPersonDto => ({
  firstName: r.firstName, middleName: r.middleName, lastName: r.lastName, gender: r.gender, dateOfBirth: r.dateOfBirth,
  ageGroup: ageGroupFromDob(r.dateOfBirth), nationalIdNumber: r.nationalIdNumber
});

/** Uploaded file (multer memory storage). */
export interface UploadedDoc {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * Farmer registry & demand capture (REQ-1.1-001..007).
 * Public contract used by other modules: toFrontend, manyToFrontend, qualityFlags, getRow, unitOf, recommendedQtl,
 * classifyDemand, farmsOf.
 */
@Injectable()
export class FarmersService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Farmer) readonly repo: Repository<Farmer>,
    @InjectRepository(Farm) readonly farmRepo: Repository<Farm>,
    @InjectRepository(FarmerDemand) readonly demandRepo: Repository<FarmerDemand>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly workflow: WorkflowService,
    private readonly verification: FarmerVerificationService,
    private readonly hierarchy: HierarchyService,
    private readonly recommendations: RecommendationService,
    private readonly events: DomainEvents
  ) {}

  // ------------------------------------------------------------------ rules

  anomalyThreshold(): Promise<number> {
    return this.settings.get<number>('anomalyThresholdPct', RULES.anomalyThresholdPct);
  }

  /** Maximum total farm area for a region or city administration (REQ-1.1-001: configurable per region). */
  async maxFarmSizeHa(regionId: string): Promise<number> {
    const s = await this.settings.get<MaxFarmSize | null>('maxFarmSizeHa', null);
    return s?.byRegion?.[regionId] ?? s?.default ?? RULES.defaultMaxFarmSizeHa;
  }

  /**
   * Recommended quintals of a fertilizer for an area, at the NSIS soil-based rate of the region (REQ-1.5-001); the same
   * calculation as seasonal demand (RecommendationService), so every screen shows one recommendation.
   */
  async recommendedQtl(type: string, farmSizeHa: number, regionId: string | null): Promise<number> {
    return this.recommendations.recommendedQtl(await this.recommendations.ratesForRegion(regionId), type, farmSizeHa);
  }

  /** REQ-1.1-007: classify a demand line against the agronomic recommendation. */
  classifyDemand(requestedQtl: number, recommended: number, thresholdPct: number): 'FLAGGED_ANOMALY' | 'PENDING_REVIEW' {
    const limit = recommended * (1 + thresholdPct / 100);
    return requestedQtl > limit ? 'FLAGGED_ANOMALY' : 'PENDING_REVIEW';
  }

  async qualityFlags(farmer: Farmer, demands: FarmerDemand[], thresholdPct?: number): Promise<QualityFlag[]> {
    const threshold = thresholdPct ?? (await this.anomalyThreshold());
    const flags: QualityFlag[] = [];
    for (const d of demands) {
      if (d.recommendedQtl > 0 && d.requestedQtl > d.recommendedQtl * (1 + threshold / 100)) {
        const pct = round(((d.requestedQtl - d.recommendedQtl) / d.recommendedQtl) * 100, 1);
        flags.push({ code: 'DEMAND_ANOMALY', severity: 'WARNING', type: d.type, message: `${d.type} request exceeds agronomic recommendation by +${pct}% (threshold ${threshold}%)` });
      }
    }
    if (farmer.creditArrearsEtb > 0) {
      flags.push({ code: 'OUTSTANDING_ARREARS', severity: 'WARNING', message: `Outstanding credit arrears of ${farmer.creditArrearsEtb.toLocaleString('en-US')} ETB` });
    }
    if (farmer.faydaStatus !== 'VERIFIED_ACTIVE') flags.push({ code: 'FAYDA_PENDING', severity: 'WARNING', message: 'Fayda Verification Pending' });
    const farms = farmer.farms ?? (await this.farmsOf([farmer.id])).get(farmer.id) ?? [];
    const missing = [
      ...(!farmer.phone ? ['phone'] : []),
      ...(!farmer.kebeleId ? ['kebele_id'] : []),
      ...(!farms.some(f => f.active) ? ['farm'] : [])
    ];
    if (missing.length) flags.push({ code: 'INCOMPLETE', severity: 'BLOCKING', message: `Missing mandatory fields: ${missing.join(', ')}` });
    return flags;
  }

  // ------------------------------------------------------------------ mapping

  async demandsOf(farmerId: string, manager?: EntityManager): Promise<FarmerDemand[]> {
    return (manager ? manager.getRepository(FarmerDemand) : this.demandRepo).find({ where: { farmerId }, order: { id: 'ASC' } });
  }

  /** Active farms of several farmers in one query, by farmer id (ordered by farm id). */
  async farmsOf(farmerIds: string[], manager?: EntityManager): Promise<Map<string, Farm[]>> {
    const out = new Map<string, Farm[]>(farmerIds.map(id => [id, []]));
    if (!farmerIds.length) return out;
    const rows = await (manager ? manager.getRepository(Farm) : this.farmRepo).find({ where: { farmerId: In(farmerIds), active: true }, order: { id: 'ASC' } });
    for (const r of rows) out.get(r.farmerId)!.push(r);
    return out;
  }

  farmView(f: Farm): FarmViewDto {
    return {
      id: f.id, landCertNumber: f.landCertNumber, landCertStatus: f.landCertStatus, landCertVerified: f.landCertStatus === 'VERIFIED', sizeHa: f.sizeHa, tenure: f.tenure,
      irrigation: !!f.irrigation, irrigationType: f.irrigationType, irrigationDetail: f.irrigationDetail,
      gps: f.gpsLat !== null && f.gpsLat !== undefined ? { lat: f.gpsLat, lng: f.gpsLng as number } : null,
      crops: f.crops || [], version: f.version
    };
  }

  /** Frontend farmer shape. Loads demand lines and farms when they are not loaded. */
  async toFrontend(farmer: Farmer, opts: { thresholdPct?: number; manager?: EntityManager } = {}): Promise<FarmerViewDto> {
    const f = farmer;
    const lines = f.demands ? [...f.demands].sort((a, b) => a.id - b.id) : await this.demandsOf(f.id, opts.manager);
    const farms = f.farms
      ? f.farms.filter(x => x.active).sort((a, b) => a.id.localeCompare(b.id))
      : (await this.farmsOf([f.id], opts.manager)).get(f.id)!;
    const first = farms[0];
    return {
      id: f.id,
      name: f.name,
      firstName: f.firstName, middleName: f.middleName, lastName: f.lastName, motherName: f.motherName,
      faydaId: f.faydaId,
      faydaStatus: f.faydaStatus,
      atiFarmerId: f.atiFarmerId,
      atiStatus: f.atiStatus,
      nationalIdNumber: f.nationalIdNumber,
      phone: f.phone,
      phoneSecondary: f.phoneSecondary,
      gender: f.gender,
      ageGroup: f.ageGroup,
      householdSize: f.householdSize,
      educationLevel: f.educationLevel,
      primaryOccupation: f.primaryOccupation,
      adminUnitId: f.adminUnitId,
      region: f.region, zone: f.zone, woreda: f.woreda, kebele: f.kebele,
      regionId: f.regionId, zoneId: f.zoneId, woredaId: f.woredaId, kebeleId: f.kebeleId,
      cooperative: f.cooperative,
      farms: farms.map(x => this.farmView(x)),
      landCertNumber: first?.landCertNumber ?? null,
      landCertVerified: farms.length > 0 && farms.every(x => x.landCertStatus === 'VERIFIED'),
      farmSizeHa: round(farms.reduce((s, x) => s + x.sizeHa, 0)),
      irrigationAccess: first ? (first.irrigation ? `Yes (${first.irrigationDetail || first.irrigationType || 'Other'})` : 'No') : null,
      landTenure: first?.tenure ?? null,
      crops: [...new Set(farms.flatMap(x => x.crops || []))],
      targetCrop: f.targetCrop,
      season: f.season || (await this.activeSeasonName(f.id)),
      demands: lines.map(d => ({
        type: d.type, requestedQtl: d.requestedQtl, recommendedQtl: d.recommendedQtl, approvedQtl: d.approvedQtl,
        status: d.status, reviewComment: d.reviewComment || undefined
      })),
      submissionDate: f.submissionDate,
      daName: f.daName,
      creditScore: f.creditScore,
      creditArrearsETB: f.creditArrearsEtb,
      telebirrPhone: f.telebirrPhone,
      cbeAccount: f.cbeAccount,
      photoUrl: f.photoUrl,
      consentGiven: !!f.consentGiven,
      consentWithdrawnAt: stamp(f.consentWithdrawnAt),
      approvalLevel: f.approvalLevel,
      notes: f.notes,
      gps: first && first.gpsLat !== null && first.gpsLat !== undefined ? { lat: first.gpsLat, lng: first.gpsLng as number } : null,
      source: f.source,
      version: f.version,
      updatedAt: stamp(f.updatedAt),
      qualityFlags: await this.qualityFlags({ ...f, farms } as Farmer, lines, opts.thresholdPct)
    };
  }

  private async activeSeasonName(farmerId: string): Promise<string> {
    const row = await this.ds.query(
      `SELECT coalesce(s.name, ds.season_id) as season FROM demand_submissions ds LEFT JOIN seasons s ON s.id = ds.season_id
       WHERE ds.farmer_id = $1 ORDER BY coalesce(s.is_current, false) DESC, ds.created_at DESC LIMIT 1`,
      [farmerId]
    );
    if (row[0]?.season) return row[0].season;
    return (await this.settings.currentSeason()) || 'Meher 2026';
  }

  /** Map many farmers with one settings lookup and one farms query. */
  async manyToFrontend(rows: Farmer[]): Promise<FarmerViewDto[]> {
    const thresholdPct = await this.anomalyThreshold();
    const farms = await this.farmsOf(rows.filter(r => !r.farms).map(r => r.id));
    const ids = rows.map(r => r.id);
    const seasonMap = new Map<string, string>();
    if (ids.length > 0) {
      const sRows = await this.ds.query(
        `SELECT DISTINCT ON (ds.farmer_id) ds.farmer_id, coalesce(s.name, ds.season_id) as season
         FROM demand_submissions ds
         LEFT JOIN seasons s ON s.id = ds.season_id
         WHERE ds.farmer_id = ANY($1)
         ORDER BY ds.farmer_id, coalesce(s.is_current, false) DESC, ds.created_at DESC`,
        [ids]
      );
      for (const r of sRows) seasonMap.set(r.farmer_id, r.season);
    }
    const defaultSeason = (await this.settings.currentSeason()) || 'Meher 2026';
    return Promise.all(
      rows.map(f => {
        const enrichedSeason = f.season || seasonMap.get(f.id) || defaultSeason;
        const farmerWithFarms = f.farms ? { ...f, season: enrichedSeason } as Farmer : ({ ...f, farms: farms.get(f.id), season: enrichedSeason } as Farmer);
        return this.toFrontend(farmerWithFarms, { thresholdPct });
      })
    );
  }

  async getRow(id: string, manager?: EntityManager): Promise<Farmer> {
    if (!id) throw Errors.notFound('Farmer');
    const f = await (manager ? manager.getRepository(Farmer) : this.repo).findOne({ where: { id, deleted: false } });
    if (!f) throw Errors.notFound('Farmer');
    return f;
  }

  unitOf(f: Farmer): UnitRef {
    return { regionId: f.regionId, zoneId: f.zoneId, woredaId: f.woredaId, kebeleId: f.kebeleId };
  }

  /** The farmer, if inside the user's area (403 OUT_OF_SCOPE otherwise). */
  async scopedRow(user: AuthUser, id: string, manager?: EntityManager): Promise<Farmer> {
    return this.getScoped(user, id, manager);
  }

  private async getScoped(user: AuthUser, id: string, manager?: EntityManager): Promise<Farmer> {
    const f = await this.getRow(id, manager);
    assertInScope(user, { ...this.unitOf(f), path: await this.hierarchy.adminUnits.pathOf(f.adminUnitId) }, 'farmer');
    return f;
  }

  // ------------------------------------------------------------------ queries

  async list(user: AuthUser, q: ListFarmersQueryDto): Promise<FarmerViewDto[]> {
    const s = scopeCondition(user, 'f', 'adminUnitId');
    const qb = this.repo.createQueryBuilder('f').leftJoinAndSelect('f.demands', 'd').where('f.deleted = false').andWhere(s.sql, s.params);
    if (q.q) {
      qb.andWhere(
        new Brackets(w => {
          w.where('f.name ILIKE :q OR f.id ILIKE :q OR f.faydaId ILIKE :q OR f.phone ILIKE :q OR f.kebele ILIKE :q')
            .orWhere('EXISTS (SELECT 1 FROM farms sf WHERE sf.farmer_id = f.id AND sf.active AND sf.land_cert_number ILIKE :q)');
        }),
        { q: `%${q.q.trim()}%` }
      );
    }
    if (q.unitId) {
      qb.andWhere('f.adminUnitId IN (SELECT fu.id FROM admin_units fu WHERE fu.path <@ (SELECT fp.path FROM admin_units fp WHERE fp.id = :unitId))', { unitId: q.unitId });
    }
    if (q.kebeleId) qb.andWhere('f.kebeleId = :kebeleId', { kebeleId: q.kebeleId });
    if (q.woredaId) qb.andWhere('f.woredaId = :woredaId', { woredaId: q.woredaId });
    if (q.regionId) qb.andWhere('f.regionId = :regionId', { regionId: q.regionId });
    if (q.faydaStatus) qb.andWhere('f.faydaStatus = :faydaStatus', { faydaStatus: q.faydaStatus });
    if (q.gender) qb.andWhere('f.gender = :gender', { gender: q.gender });
    if (q.approvalLevel) {
      // one level, or several separated by commas (a registry tab: e.g. returned for revision + partially approved)
      const levels = q.approvalLevel.split(',').map(s => s.trim()).filter(Boolean);
      qb.andWhere('f.approvalLevel IN (:...approvalLevels)', { approvalLevels: levels });
    }
    if (q.season) qb.andWhere('EXISTS (SELECT 1 FROM demand_submissions ds LEFT JOIN seasons s ON s.id = ds.season_id WHERE ds.farmer_id = f.id AND (s.name = :season OR ds.season_id = :season))', { season: q.season });
    if (q.status) qb.andWhere('EXISTS (SELECT 1 FROM farmer_demands sd WHERE sd.farmer_id = f.id AND sd.status = :dstatus)', { dstatus: q.status });
    if (q.minRequestedQtl) {
      qb.andWhere('(SELECT SUM(sd.requested_qtl) FROM farmer_demands sd WHERE sd.farmer_id = f.id) > :minQ', { minQ: Number(q.minRequestedQtl) });
    }
    const dir = q.order === 'desc' ? 'DESC' : 'ASC';
    if (q.sort === 'farmSize') {
      qb.addSelect('(SELECT coalesce(SUM(sf.size_ha), 0) FROM farms sf WHERE sf.farmer_id = f.id AND sf.active)', 'farm_area').orderBy('farm_area', dir);
    } else {
      const sortMap: Record<string, string> = { name: 'f.name', date: 'f.submissionDate', id: 'f.id' };
      qb.orderBy(sortMap[q.sort || ''] || 'f.id', dir);
    }
    qb.addOrderBy('f.id', 'ASC').addOrderBy('d.id', 'ASC');
    return this.manyToFrontend(await qb.getMany());
  }

  /** Recommendation preview for the registration form: an area in a kebele (its region's soil rates). */
  async recommendation(farmSizeHa: unknown, kebeleId?: string) {
    const ha = Number(farmSizeHa) || 0;
    const regionId = kebeleId ? (await this.kebelePlace(kebeleId)).regionId : null;
    const rates = await this.recommendations.ratesForRegion(regionId);
    return {
      farmSizeHa: ha,
      regionId,
      recommendedQtl: Object.fromEntries(
        Object.keys(rates).map(t => [t === 'NPS_B' ? 'NPSB' : t, this.recommendations.recommendedQtl(rates, t, ha)])
      ),
      anomalyThresholdPct: await this.anomalyThreshold()
    };
  }

  /** The active farmer holding a Fayda ID, land certificate (through an active farm) or ATI record. */
  private async findActive(by: 'fayda' | 'cert' | 'ati', value: string, m?: EntityManager): Promise<{ id: string; name: string; kebele: string; adminUnitId: string } | null> {
    const where = {
      fayda: 'f.fayda_id = $1',
      cert: 'EXISTS (SELECT 1 FROM farms p WHERE p.farmer_id = f.id AND p.active AND p.land_cert_number = $1)',
      ati: 'f.ati_farmer_id = $1'
    }[by];
    const [row] = await (m ?? this.ds).query(
      `SELECT f.id, f.name, f.kebele, f.admin_unit_id AS "adminUnitId" FROM farmers f WHERE NOT f.deleted AND ${where} LIMIT 1`,
      [value]
    );
    return row ?? null;
  }

  /**
   * The existing farmer shown when a registration would be a duplicate (REQ-1.1-004 "display existing farmer
   * information"). Registration is national, so a farmer of another area is named too, without a link.
   */
  existingFarmerInfo(user: AuthUser, row: { id: string; name: string; kebele: string; adminUnitId: string }): Promise<ExistingFarmerDto> {
    return this.existing(user, row) as Promise<ExistingFarmerDto>;
  }

  private async existing(user: AuthUser, row: { id: string; name: string; kebele: string; adminUnitId: string } | null): Promise<ExistingFarmerDto | null> {
    if (!row) return null;
    const path = await this.hierarchy.adminUnits.pathOf(row.adminUnitId);
    return { id: row.id, name: row.name, kebele: row.kebele, inScope: inScope(user, { kebeleId: row.adminUnitId, path }) };
  }

  /**
   * Look a farmer up before registering (REQ-1.1-003 / REQ-1.5-003 pre-population): Fayda demographics, the NRLAIS
   * certificate and the ATI registry record, plus farmers EFMIS already holds with the same Fayda ID, certificate or
   * ATI record. Every registry call is logged; nothing from Fayda is stored here.
   */
  async lookup(user: AuthUser, dto: FarmerLookupDto, ctx: RequestContext): Promise<FarmerLookupResultDto> {
    const kebeleId = dto.kebeleId || user.kebeleId || null;
    if (dto.kebeleId) {
      const k = await this.kebelePlace(dto.kebeleId);
      assertInScope(user, { regionId: k.regionId, zoneId: k.zoneId, woredaId: k.woredaId, kebeleId: k.unitId, path: k.path }, 'kebele');
    }
    const faydaId = dto.faydaId ? normalizeFaydaId(dto.faydaId) : null;
    const cert = dto.landCertNumber?.trim() || null;
    const out: FarmerLookupResultDto = { fayda: null, land: null, ati: null, duplicates: { byFaydaId: null, byLandCertificate: null, byAti: null } };

    if (faydaId) {
      const { check } = await this.verification.fayda(faydaId, { user });
      out.fayda = check.status === 'VERIFIED'
        ? { status: check.missing.length ? 'PARTIAL' : 'VERIFIED', message: check.missing.length ? FAYDA_MESSAGES.PARTIAL : null, record: faydaView(check.record), missing: check.missing }
        : { status: check.status, message: check.message, record: null, missing: [] };
      out.duplicates.byFaydaId = await this.existing(user, await this.findActive('fayda', faydaId));
    }
    if (cert) {
      const { check } = await this.verification.land(cert, { user });
      out.land = { status: check.status, message: 'message' in check ? check.message : null, registeredAreaHa: check.status === 'VERIFIED' ? check.registeredAreaHa : null };
      out.duplicates.byLandCertificate = await this.existing(user, await this.findActive('cert', cert));
    }
    if (faydaId && out.fayda?.status !== 'INVALID') {
      const { check } = await this.verification.ati({ faydaId, kebeleId }, { user });
      out.ati = { status: check.status, message: 'message' in check ? check.message : null, record: 'record' in check ? check.record : null };
      if ('record' in check) out.duplicates.byAti = await this.existing(user, await this.findActive('ati', check.record.atiFarmerId));
    }
    await this.audit.record(user, 'FARMER_LOOKUP', faydaId ?? cert, {
      fayda: out.fayda?.status ?? null, land: out.land?.status ?? null, ati: out.ati?.status ?? null
    }, { ...ctx, unitId: kebeleId ?? undefined });
    return out;
  }

  /** Farmer record (identity, phone, land): every view is audited (REQ-1.7-002). */
  async findOne(user: AuthUser, id: string, ctx: RequestContext) {
    const f = await this.getScoped(user, id);
    await this.audit.record(user, 'SENSITIVE_DATA_VIEWED', f.id, { record: 'FARMER' }, { ...ctx, unitId: f.adminUnitId });
    return this.toFrontend(f);
  }

  async history(user: AuthUser, id: string) {
    const f = await this.getScoped(user, id);
    const pastSubmissions = await this.ds.query(
      `SELECT ds.id, coalesce(s.name, ds.season_id) as season, ds.status as approval_level
       FROM demand_submissions ds
       LEFT JOIN seasons s ON s.id = ds.season_id
       WHERE ds.farmer_id = $1
       ORDER BY ds.created_at DESC`,
      [f.id]
    );
    return {
      approvals: (await this.workflow.history('FARMER', f.id)).map(a => ({
        level: a.level, action: a.action, comments: a.comments, details: a.details, by: a.by, at: a.at, signatureId: a.signatureId
      })),
      audit: await this.audit.list({ target: f.id }),
      previousSeasons: pastSubmissions.map((p: any) => ({ id: p.id, season: p.season, approval_level: p.approval_level }))
    };
  }

  // ------------------------------------------------------------------ registration

  /** Next FARM-YYYY-XXXXX inside a transaction holding the allocation lock. */
  private async nextFarmId(m: EntityManager): Promise<string> {
    await m.query('SELECT pg_advisory_xact_lock($1)', [FARM_ID_LOCK]);
    const year = new Date().getFullYear();
    const rows: Array<{ id: string }> = await m.query('SELECT id FROM farmers WHERE id LIKE $1 ORDER BY id DESC LIMIT 1', [`FARM-${year}-%`]);
    const next = rows.length ? parseInt(rows[0].id.split('-')[2], 10) + 1 : 1;
    return `FARM-${year}-${String(next).padStart(5, '0')}`;
  }

  /** Next PLOT-YYYY-XXXXX inside a transaction holding the allocation lock. */
  private async nextPlotId(m: EntityManager): Promise<string> {
    await m.query('SELECT pg_advisory_xact_lock($1)', [PLOT_ID_LOCK]);
    const year = new Date().getFullYear();
    const rows: Array<{ id: string }> = await m.query('SELECT id FROM farms WHERE id LIKE $1 ORDER BY id DESC LIMIT 1', [`PLOT-${year}-%`]);
    const next = rows.length ? parseInt(rows[0].id.split('-')[2], 10) + 1 : 1;
    return `PLOT-${year}-${String(next).padStart(5, '0')}`;
  }

  /**
   * A kebele on the unit tree and the chain farmers carry: region (or city administration), zone (none under a special
   * woreda or a city administration), woreda (or special woreda).
   */
  async kebelePlace(kebeleId: string): Promise<KebelePlace> {
    const units = this.hierarchy.adminUnits;
    const k = await units.findById(kebeleId);
    if (!k || k.type !== 'KEBELE') throw Errors.badRequest(`Unknown kebele ${kebeleId}`);
    if (!k.active) throw Errors.unprocessable(`${k.name} is deactivated`, [{ field: 'kebeleId', message: `${k.name} is deactivated` }]);
    const chain = await units.ancestors(k);
    const region = chain.find(u => u.type === 'REGION' || u.type === 'CITY_ADMIN');
    const zone = chain.find(u => u.type === 'ZONE') ?? null;
    const woreda = chain.find(u => u.type === 'WOREDA' || u.type === 'SPECIAL_WOREDA');
    if (!region || !woreda) throw Errors.unprocessable(`${k.name} is not placed under a woreda and a region`);
    return {
      unitId: k.id, path: k.path, regionId: region.id, zoneId: zone?.id ?? null, woredaId: woreda.id,
      region: region.name, zone: zone?.name ?? null, woreda: woreda.name, kebele: k.name
    };
  }

  /** Farm size rules: each farm above zero, the farmer's total at most the region maximum. */
  private async assertArea(regionId: string, sizes: number[], field = 'farmSizeHa'): Promise<void> {
    const max = await this.maxFarmSizeHa(regionId);
    const total = round(sizes.reduce((s, x) => s + x, 0));
    if (sizes.some(x => !(x > 0)) || total > max) {
      const message = `Farm size must be greater than zero and at most ${max} ha in total`;
      throw Errors.unprocessable(message, [{ field, message }]);
    }
  }

  /**
   * Validate & register a farmer with their first farm (REQ-1.1-001). Used by online registration and offline sync.
   * The farmer, the farm, the demand lines, the audit entry and the kebele notification commit atomically.
   */
  async register(user: AuthUser, input: RegisterFarmerDto, ctx: RequestContext, opts: { source?: 'ONLINE' | 'OFFLINE_SYNC' } = {}) {
    const source = opts.source || 'ONLINE';
    // The kebele must be inside the registering user's unit (a DA: their own kebele)
    const kebeleId = input.kebeleId || user.kebeleId;
    if (!kebeleId) throw Errors.badRequest('kebeleId is required');
    const k = await this.kebelePlace(kebeleId);
    assertInScope(user, { regionId: k.regionId, zoneId: k.zoneId, woredaId: k.woredaId, kebeleId, path: k.path }, 'kebele');
    const maxHa = await this.maxFarmSizeHa(k.regionId);
    // hectares to 2 decimals (the column scale) before any rule or recommendation uses them
    input.farmSizeHa = round(input.farmSizeHa);

    const fullName = [input.firstName, input.middleName, input.lastName].filter(Boolean).join(' ').trim();
    const errors: Array<{ field: string; message: string }> = [];
    if (fullName.length < RULES.minFarmerNameLength) errors.push({ field: 'firstName', message: 'Farmer name must be provided (minimum 3 characters)' });
    if (!RULES.phoneRegex.test(input.phone || '')) errors.push({ field: 'phone', message: 'Phone number must be valid Ethiopian format (09XXXXXXXX or 07XXXXXXXX)' });
    if (input.phoneSecondary && !RULES.phoneRegex.test(input.phoneSecondary)) errors.push({ field: 'phoneSecondary', message: 'Secondary phone must be valid Ethiopian format' });
    if (!(input.farmSizeHa > 0) || input.farmSizeHa > maxHa) {
      errors.push({ field: 'farmSizeHa', message: `Farm size must be greater than zero and at most ${maxHa} ha for ${k.region}` });
    }
    if (errors.length) throw Errors.unprocessable('Farmer registration validation failed', errors);

    const checks = await this.identityChecks(user, input, k.unitId, fullName);
    const { faydaStatus, faydaRecord, land, ati } = checks;
    const threshold = await this.anomalyThreshold();
    const season = input.season || (await this.settings.currentSeason());
    const coop = input.cooperativeMember === false ? null : input.cooperative || null;

    // Demand lines: explicit array, or the two quantities the DA screen captures (reqNpsb / reqUrea)
    const demandInput = input.demands && input.demands.length
      ? input.demands
      : [{ type: 'NPSB', requestedQtl: input.reqNpsb }, { type: 'UREA', requestedQtl: input.reqUrea }].filter(d => d.requestedQtl !== undefined && d.requestedQtl !== null);
    const rates = await this.recommendations.ratesForRegion(k.regionId);
    const lines = demandInput.map(d => {
      const recommended = this.recommendations.recommendedQtl(rates, d.type, input.farmSizeHa);
      const requested = Number(d.requestedQtl);
      return { type: d.type, requestedQtl: round(requested), recommendedQtl: recommended, approvedQtl: null, status: this.classifyDemand(requested, recommended, threshold) };
    });
    const anomalies = lines.filter(l => l.status === 'FLAGGED_ANOMALY');
    const at = input.clientTimestamp ? parseStamp(input.clientTimestamp) : null;
    const timestamps = at && !Number.isNaN(at.getTime()) ? { createdAt: at, updatedAt: at } : {};
    const daName = user.role === 'DA'
      ? user.name
      : (await this.hierarchy.kebeles.findOne({ where: { id: kebeleId }, select: ['id', 'daName'] }))?.daName || user.name;

    const farmer = await this.ds.transaction(async m => {
      const id = await this.nextFarmId(m);
      await m.getRepository(Farmer).insert({
        id,
        firstName: input.firstName, middleName: input.middleName || null, lastName: input.lastName || null, name: fullName,
        motherName: input.motherName || null, faydaId: input.faydaId ? normalizeFaydaId(input.faydaId) : null, faydaStatus,
        atiFarmerId: ati.status === 'MATCH' ? ati.record.atiFarmerId : null,
        atiStatus: ati.status === 'MATCH' ? 'LINKED' : ati.status === 'UNAVAILABLE' ? 'PENDING' : 'NOT_FOUND',
        nationalIdNumber: faydaRecord?.nationalIdNumber || input.nationalIdNumber || null,
        phone: input.phone, phoneSecondary: input.phoneSecondary || null, gender: input.gender || faydaRecord?.gender || null,
        ageGroup: input.ageGroup || null, householdSize: input.householdSize ?? null, educationLevel: input.educationLevel || null,
        primaryOccupation: input.primaryOccupation || null,
        adminUnitId: k.unitId, regionId: k.regionId, zoneId: k.zoneId, woredaId: k.woredaId, kebeleId: k.unitId,
        region: k.region, zone: k.zone, woreda: k.woreda, kebele: k.kebele,
        cooperative: coop, targetCrop: input.targetCrop || null,
        submissionDate: today(),
        daUserId: user.role === 'DA' ? user.id : null, daName,
        creditScore: null, creditArrearsEtb: 0, telebirrPhone: input.phone, cbeAccount: null,
        approvalLevel: PENDING_KEBELE,
        notes: anomalies.length
          ? `Anomaly flagged: ${anomalies.map(a => a.type).join(', ')} exceeds NSIS recommended rate by more than ${threshold}%.`
          : input.notes || null,
        consentGiven: !!input.consent,
        source, clientUuid: input.clientUuid || null, deviceId: input.deviceId || null,
        ...timestamps
      });
      await m.getRepository(Farm).insert({
        id: await this.nextPlotId(m), farmerId: id, landCertNumber: input.landCertNumber, landCertStatus: land.status === 'VERIFIED' ? 'VERIFIED' : 'PENDING',
        sizeHa: input.farmSizeHa, tenure: input.landTenure || null, ...irrigationOf(input.irrigationAccess, input.irrigationType, input.irrigationDetail),
        gpsLat: input.gps?.lat ?? null, gpsLng: input.gps?.lng ?? null, crops: input.crops || [], ...timestamps
      });
      if (lines.length) {
        await m.getRepository(FarmerDemand).insert(lines.map(l => ({ ...l, farmerId: id })));
        const seasonRow = await m.getRepository(Season).findOne({
          where: [{ name: season }, { id: season }]
        });
        const seasonId = seasonRow?.id || 'MEHER-2026';
        const subId = submissionId(seasonId, id);
        const totalReq = round(lines.reduce((s, l) => s + l.requestedQtl, 0));
        const totalRec = round(lines.reduce((s, l) => s + l.recommendedQtl, 0));
        await m.getRepository(DemandSubmission).insert({
          id: subId,
          farmerId: id,
          seasonId,
          adminUnitId: k.unitId,
          status: 'SUBMITTED',
          qualityFlags: anomalies.map(a => ({ code: 'EXCESS_DEMAND', severity: 'WARNING', reason: `${a.type} anomaly` })),
          notes: anomalies.length
            ? `Anomaly flagged: ${anomalies.map(a => a.type).join(', ')} exceeds NSIS recommended rate by more than ${threshold}%.`
            : input.notes || null,
          totalRequestedQtl: totalReq,
          totalRecommendedQtl: totalRec,
          totalApprovedQtl: null,
          submittedAt: timestamps.createdAt || new Date(),
          submittedBy: user.role === 'DA' ? user.id : null,
          ...timestamps
        });
        await m.getRepository(DemandLine).insert(lines.map(l => ({
          id: `${subId}-${l.type === 'NPSB' || l.type === 'NPS' ? 'NPS_B' : l.type}`,
          submissionId: subId,
          fertilizerType: l.type === 'NPSB' || l.type === 'NPS' ? 'NPS_B' : l.type,
          requestedQtl: l.requestedQtl,
          recommendedQtl: l.recommendedQtl,
          approvedQtl: null,
          qualityFlags: l.status === 'FLAGGED_ANOMALY' ? [{ code: 'ANOMALY', severity: 'WARNING' }] : [],
          ...timestamps
        })));
      }
      await this.verification.attach(checks.logIds, id, m);
      const row = await this.getRow(id, m);
      const out = await this.toFrontend(row, { thresholdPct: threshold, manager: m });
      const unitCtx = { ...ctx, unitId: k.unitId };

      if (source === 'ONLINE') {
        await this.audit.record(user, 'FARMER_REGISTERED', id, { new: { name: out.name, kebele: out.kebele, farms: out.farms, demands: out.demands } }, unitCtx, m);
        await this.notifications.notify({
          role: 'KEBELE', unitId: out.kebeleId, title: 'New farmer demand submitted', message: `${out.name} (${out.id}) is pending kebele review`, link: '/kebele/pending'
        }, m);
      } else {
        await this.audit.record(user, 'FARMER_REGISTRATION_OFFLINE_SYNC', id, { deviceId: input.deviceId, enteredAt: input.clientTimestamp }, { ...unitCtx, source: 'MOBILE' }, m);
      }
      return out;
    });

    return { farmer, warnings: checks.warnings };
  }

  /**
   * Identity, land and registry checks of a new registration (REQ-1.1-003, REQ-1.1-004, REQ-1.5-003), in order:
   *  - the land certificate and Fayda ID are not held by another active farmer (409 with that farmer);
   *  - Fayda: a malformed or unknown ID, or a first name / gender that differs from Fayda, is refused (422);
   *    unavailable → registered as "Fayda Verification Pending"; a partial record is accepted with a warning;
   *  - NRLAIS: an unknown certificate is refused (422); unavailable → the farm's certificate is "pending";
   *  - ATI: an active registry farmer in another kebele is refused (409 with the ATI record), the same farmer in this
   *    kebele is linked (unless another EFMIS farmer already is); unavailable → "pending".
   * Every registry call is logged; the log rows are attached to the farmer once registered.
   */
  private async identityChecks(user: AuthUser, input: RegisterFarmerDto, kebeleId: string, fullName: string) {
    const faydaId = input.faydaId ? normalizeFaydaId(input.faydaId) : null;
    const dupCert = await this.findActive('cert', input.landCertNumber);
    if (dupCert) {
      throw Errors.conflict('Land certificate number is already registered (duplicate registration)', {
        field: 'landCertNumber', existingFarmer: await this.existing(user, dupCert)
      });
    }
    if (faydaId) {
      const dup = await this.findActive('fayda', faydaId);
      if (dup) throw Errors.conflict(FAYDA_MESSAGES.DUPLICATE, { field: 'faydaId', existingFarmer: await this.existing(user, dup) });
    }

    const logIds: string[] = [];
    const warnings: string[] = [];
    let faydaStatus = 'FAYDA_VERIFICATION_PENDING';
    let faydaRecord: FaydaRecord | null = null;
    if (faydaId) {
      const { check, logId } = await this.verification.fayda(faydaId, { user, expected: { firstName: input.firstName, gender: input.gender } });
      logIds.push(logId);
      if (check.status === 'INVALID') throw Errors.unprocessable(check.message, [{ field: 'faydaId', message: check.message }]);
      if (check.status === 'MISMATCH') throw Errors.unprocessable(check.message, check.fields.map(field => ({ field, message: check.message })));
      if (check.status === 'UNAVAILABLE') warnings.push(check.message);
      if (check.status === 'VERIFIED') {
        faydaStatus = 'VERIFIED_ACTIVE';
        faydaRecord = check.record;
        if (check.missing.length) warnings.push(FAYDA_MESSAGES.PARTIAL);
      }
    } else {
      warnings.push(NO_FAYDA_MESSAGE);
    }

    const { check: land, logId: landLog } = await this.verification.land(input.landCertNumber, { user });
    logIds.push(landLog);
    if (land.status === 'NOT_FOUND') throw Errors.unprocessable(land.message, [{ field: 'landCertNumber', message: land.message }]);
    if (land.status === 'UNAVAILABLE') warnings.push(land.message);

    const { check: ati, logId: atiLog } = await this.verification.ati({ faydaId, fullName, kebeleId }, { user });
    logIds.push(atiLog);
    if (ati.status === 'REGISTERED_ELSEWHERE') throw Errors.conflict(ati.message, { field: 'faydaId', atiRecord: ati.record });
    if (ati.status === 'MATCH') {
      const linked = await this.findActive('ati', ati.record.atiFarmerId);
      if (linked) throw Errors.conflict(ATI_MESSAGES.LINKED, { field: 'faydaId', atiRecord: ati.record, existingFarmer: await this.existing(user, linked) });
    }
    if (ati.status === 'UNAVAILABLE') warnings.push(ati.message);

    return { faydaStatus, faydaRecord, land, ati, logIds, warnings };
  }

  // ------------------------------------------------------------------ edits

  private assertEditable(f: Farmer): void {
    if (!EDITABLE_LEVELS.includes(f.approvalLevel)) {
      throw Errors.conflict(`Record is "${f.approvalLevel}" and can no longer be edited; request an amendment instead`);
    }
  }

  /**
   * Recompute the recommended quantity and status of every demand line from the farmer's active farm area (after a
   * farm change), or replace the lines with `lines`.
   */
  private async refreshDemands(farmerId: string, m: EntityManager, lines?: Array<{ type: string; requestedQtl: number }>): Promise<void> {
    const area = round((await this.farmsOf([farmerId], m)).get(farmerId)!.reduce((s, x) => s + x.sizeHa, 0));
    const farmer = await m.getRepository(Farmer).findOne({ where: { id: farmerId }, select: ['id', 'regionId'] });
    const rates = await this.recommendations.ratesForRegion(farmer?.regionId);
    const current = lines || (await this.demandsOf(farmerId, m)).map(d => ({ type: d.type, requestedQtl: d.requestedQtl }));
    const threshold = await this.anomalyThreshold();
    for (const d of current) {
      const rec = this.recommendations.recommendedQtl(rates, d.type, area);
      await m.query(
        `INSERT INTO farmer_demands (farmer_id, type, requested_qtl, recommended_qtl, approved_qtl, status) VALUES ($1, $2, $3, $4, NULL, $5)
         ON CONFLICT (farmer_id, type) DO UPDATE SET requested_qtl = EXCLUDED.requested_qtl, recommended_qtl = EXCLUDED.recommended_qtl,
         approved_qtl = NULL, status = EXCLUDED.status, review_comment = NULL`,
        [farmerId, d.type, round(d.requestedQtl), rec, this.classifyDemand(Number(d.requestedQtl), rec, threshold)]
      );
    }
  }

  /** Farmer edit back to kebele review, guarded by the version the caller read. */
  private async touchFarmer(f: Farmer, set: Record<string, unknown>, m: EntityManager): Promise<void> {
    // version auto-increments (and updatedAt defaults to now) via the query builder
    const res = await m.createQueryBuilder().update(Farmer).set({ ...set, approvalLevel: PENDING_KEBELE } as any)
      .where('id = :id AND version = :version AND deleted = false', { id: f.id, version: f.version }).execute();
    if (!res.affected) throw Errors.conflict('Record was modified by someone else. Reload and try again.', { serverVersion: f.version });
  }

  /** Apply an edit to an editable record (PATCH and offline sync). Version-guarded against concurrent writers. */
  private async applyUpdate(f: Farmer, data: UpdateFarmerDto, m: EntityManager): Promise<void> {
    this.assertEditable(f);
    if (data.phone && !RULES.phoneRegex.test(data.phone)) throw Errors.unprocessable('Phone number must be valid Ethiopian format (09XXXXXXXX or 07XXXXXXXX)');

    // The single-farm fields edit the farmer's only farm
    const farmSet: Partial<Farm> = {};
    if (data.farmSizeHa !== undefined) farmSet.sizeHa = round(data.farmSizeHa);
    if (data.landTenure !== undefined) farmSet.tenure = data.landTenure;
    if (data.irrigationAccess !== undefined) Object.assign(farmSet, irrigationOf(data.irrigationAccess, data.irrigationType, data.irrigationDetail));
    if (data.crops) farmSet.crops = data.crops;
    if (data.gps) Object.assign(farmSet, { gpsLat: data.gps.lat, gpsLng: data.gps.lng });
    if (Object.keys(farmSet).length) {
      const farms = (await this.farmsOf([f.id], m)).get(f.id)!;
      if (farms.length !== 1) throw Errors.unprocessable('This farmer has several farms: edit each farm on the farmer profile');
      if (farmSet.sizeHa !== undefined) await this.assertArea(f.regionId, [farmSet.sizeHa]);
      await m.getRepository(Farm).update({ id: farms[0].id }, farmSet);
    }

    const fields = ['phone', 'phoneSecondary', 'householdSize', 'educationLevel', 'primaryOccupation', 'cooperative', 'targetCrop', 'notes', 'ageGroup', 'gender'] as const;
    const set: Record<string, unknown> = {};
    for (const k of fields) if (data[k] !== undefined) set[k] = data[k];
    const at = data.clientTimestamp ? parseStamp(data.clientTimestamp) : null;
    if (at && !Number.isNaN(at.getTime())) set.updatedAt = at;
    await this.touchFarmer(f, set, m);

    if (data.demands || farmSet.sizeHa !== undefined) await this.refreshDemands(f.id, m, data.demands);
  }

  async update(user: AuthUser, id: string, dto: UpdateFarmerDto, ctx: RequestContext) {
    const f = await this.getScoped(user, id);
    if (dto.version !== undefined && dto.version !== f.version) {
      throw Errors.conflict('Record was modified by someone else. Reload and try again.', { serverVersion: f.version });
    }
    const old = await this.toFrontend(f);
    await this.ds.transaction(async m => {
      await this.applyUpdate(f, dto, m);
      await this.audit.record(user, 'FARMER_UPDATED', f.id, { old: { demands: old.demands, farmSizeHa: old.farmSizeHa, phone: old.phone }, new: dto }, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return this.toFrontend(await this.getRow(f.id));
  }

  /** Soft delete: the farms become inactive so their land certificates can be registered again. */
  /**
   * Delete a farmer (kept as a deleted row for the audit trail) and the demand that would otherwise still be reviewed
   * and counted: open requests (draft, submitted, revision requested) are deleted with their lines and their review
   * cases cancelled, and the current-season demand lines cleared. Approved or rejected requests stay as history.
   * Returns the deleted request ids (for the audit entry).
   */
  private async softDelete(f: Farmer, m: EntityManager, actor: AuthUser | null): Promise<string[]> {
    await m.createQueryBuilder().update(Farmer).set({ deleted: true }).where('id = :id', { id: f.id }).execute();
    await m.getRepository(Farm).update({ farmerId: f.id, active: true }, { active: false });
    const open = await m.getRepository(DemandSubmission).find({
      where: { farmerId: f.id, status: In(OPEN_REQUEST_STATUSES) },
      select: ['id']
    });
    const ids = open.map(s => s.id);
    if (ids.length) {
      await this.workflow.cancelFor('DEMAND_SUBMISSION', ids, actor, 'Farmer deleted', m);
      await m.getRepository(DemandLine).delete({ submissionId: In(ids) });
      await m.getRepository(DemandSubmission).delete({ id: In(ids) });
    }
    await m.getRepository(FarmerDemand).delete({ farmerId: f.id });
    if (f.kebeleId) await this.events.publish(new FarmerDeleted(f.id, f.kebeleId), m);
    return ids;
  }

  async remove(user: AuthUser, id: string, dto: DeleteFarmerDto, ctx: RequestContext) {
    const f = await this.getScoped(user, id);
    if (f.approvalLevel !== PENDING_KEBELE) throw Errors.conflict('Only records pending kebele review can be deleted');
    const old = await this.toFrontend(f);
    await this.ds.transaction(async m => {
      const requests = await this.softDelete(f, m, user);
      await this.audit.record(user, 'FARMER_DELETED', f.id, { reason: dto.reason, old, deletedRequests: requests }, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return { deleted: true, id: f.id };
  }

  // ------------------------------------------------------------------ farms (REQ-1.1-001)

  /**
   * Add a farm to a farmer. Like any edit it needs an editable record and sends it back to kebele review; the
   * recommended quantities follow the new total area.
   */
  async addFarm(user: AuthUser, id: string, dto: FarmInputDto, ctx: RequestContext): Promise<FarmerViewDto> {
    const f = await this.getScoped(user, id);
    this.assertEditable(f);
    dto.sizeHa = round(dto.sizeHa);
    const farms = (await this.farmsOf([f.id])).get(f.id)!;
    await this.assertArea(f.regionId, [...farms.map(x => x.sizeHa), dto.sizeHa], 'sizeHa');
    const dup = await this.findActive('cert', dto.landCertNumber);
    if (dup) {
      throw Errors.conflict('Land certificate number is already registered (duplicate registration)', { field: 'landCertNumber', existingFarmer: await this.existing(user, dup) });
    }
    const { check: land } = await this.verification.land(dto.landCertNumber, { user, farmerId: f.id });
    if (land.status === 'NOT_FOUND') throw Errors.unprocessable(land.message, [{ field: 'landCertNumber', message: land.message }]);
    await this.ds.transaction(async m => {
      const farm: Partial<Farm> = {
        id: await this.nextPlotId(m), farmerId: f.id, landCertNumber: dto.landCertNumber, landCertStatus: land.status === 'VERIFIED' ? 'VERIFIED' : 'PENDING', sizeHa: dto.sizeHa,
        tenure: dto.tenure || null, irrigation: !!dto.irrigation, irrigationType: dto.irrigation ? dto.irrigationType || 'Other' : null,
        irrigationDetail: dto.irrigation ? dto.irrigationDetail || null : null, gpsLat: dto.gps?.lat ?? null, gpsLng: dto.gps?.lng ?? null, crops: dto.crops || []
      };
      await m.getRepository(Farm).insert(farm);
      await this.touchFarmer(f, {}, m);
      await this.refreshDemands(f.id, m);
      const added = this.farmView((await m.getRepository(Farm).findOneByOrFail({ id: farm.id })));
      await this.audit.record(user, 'FARM_ADDED', f.id, { new: added }, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return this.toFrontend(await this.getRow(f.id));
  }

  private async scopedFarm(user: AuthUser, id: string, farmId: string, m?: EntityManager): Promise<{ f: Farmer; farm: Farm }> {
    const f = await this.getScoped(user, id, m);
    const farm = await (m ? m.getRepository(Farm) : this.farmRepo).findOne({ where: { id: farmId, farmerId: f.id, active: true } });
    if (!farm) throw Errors.notFound('Farm');
    return { f, farm };
  }

  async updateFarm(user: AuthUser, id: string, farmId: string, dto: UpdateFarmDto, ctx: RequestContext): Promise<FarmerViewDto> {
    const { f, farm } = await this.scopedFarm(user, id, farmId);
    this.assertEditable(f);
    if (dto.version !== undefined && dto.version !== farm.version) {
      throw Errors.conflict('Farm was modified by someone else. Reload and try again.', { serverVersion: farm.version });
    }
    const set: Partial<Farm> = {};
    if (dto.sizeHa !== undefined) set.sizeHa = round(dto.sizeHa);
    if (dto.tenure !== undefined) set.tenure = dto.tenure;
    if (dto.irrigation !== undefined) set.irrigation = dto.irrigation;
    if (dto.irrigationType !== undefined) set.irrigationType = dto.irrigationType;
    if (dto.irrigationDetail !== undefined) set.irrigationDetail = dto.irrigationDetail || null;
    if (dto.irrigation === false) Object.assign(set, { irrigationType: null, irrigationDetail: null });
    else if (dto.irrigation && !(dto.irrigationType ?? farm.irrigationType)) set.irrigationType = 'Other';
    if (dto.gps) Object.assign(set, { gpsLat: dto.gps.lat, gpsLng: dto.gps.lng });
    if (dto.crops) set.crops = dto.crops;
    if (set.sizeHa !== undefined) {
      const others = (await this.farmsOf([f.id])).get(f.id)!.filter(x => x.id !== farm.id).map(x => x.sizeHa);
      await this.assertArea(f.regionId, [...others, set.sizeHa], 'sizeHa');
    }
    const old = this.farmView(farm);
    await this.ds.transaction(async m => {
      const res = await m.createQueryBuilder().update(Farm).set(set as any)
        .where('id = :id AND version = :version AND active', { id: farm.id, version: farm.version }).execute();
      if (!res.affected) throw Errors.conflict('Farm was modified by someone else. Reload and try again.', { serverVersion: farm.version });
      await this.touchFarmer(f, {}, m);
      if (set.sizeHa !== undefined) await this.refreshDemands(f.id, m);
      const changed = Object.keys(set).flatMap(k => (k === 'gpsLat' || k === 'gpsLng' ? ['gps'] : [k]));
      const now = this.farmView(await m.getRepository(Farm).findOneByOrFail({ id: farm.id }));
      const pick = (v: FarmViewDto) => Object.fromEntries([...new Set(changed)].map(k => [k, (v as any)[k]]));
      await this.audit.record(user, 'FARM_UPDATED', f.id, { farmId: farm.id, old: pick(old), new: pick(now) }, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return this.toFrontend(await this.getRow(f.id));
  }

  /** Remove (deactivate) a farm; a farmer keeps at least one. The land certificate becomes free again. */
  async removeFarm(user: AuthUser, id: string, farmId: string, dto: RemoveFarmDto, ctx: RequestContext): Promise<FarmerViewDto> {
    const { f, farm } = await this.scopedFarm(user, id, farmId);
    this.assertEditable(f);
    if ((await this.farmsOf([f.id])).get(f.id)!.length <= 1) throw Errors.unprocessable('A farmer needs at least one farm');
    await this.ds.transaction(async m => {
      await m.getRepository(Farm).update({ id: farm.id }, { active: false });
      await this.touchFarmer(f, {}, m);
      await this.refreshDemands(f.id, m);
      await this.audit.record(user, 'FARM_REMOVED', f.id, { farmId: farm.id, reason: dto.reason, old: this.farmView(farm) }, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return this.toFrontend(await this.getRow(f.id));
  }

  // ------------------------------------------------------------------ offline sync (REQ-1.1-006)

  private async validateAs<T extends object>(cls: new () => T, plain: Record<string, unknown>): Promise<T> {
    const obj = plainToInstance(cls, plain, { enableImplicitConversion: true });
    const errs = await validate(obj, { whitelist: true });
    if (errs.length) throw Errors.unprocessable('Request validation failed', errs.flatMap(e => flattenValidation(e)));
    return obj;
  }

  /**
   * Priority: registrations -> demand edits -> deletions. Conflict policy: last write wins (by client timestamp), audited.
   * @param rawRecords the records exactly as received (checksums are computed over the untransformed `data`)
   */
  async sync(user: AuthUser, dto: SyncFarmersDto, rawRecords: any[], ctx: RequestContext) {
    const mobile: RequestContext = { ...ctx, source: 'MOBILE' };
    const order = { CREATE: 0, UPDATE: 1, DELETE: 2 };
    const records = (dto.records ?? [])
      .map((r, i) => ({ r, raw: rawRecords?.[i]?.data ?? r.data }))
      .sort((a, b) => order[a.r.operation] - order[b.r.operation]);
    const results: any[] = [];

    for (const { r, raw } of records) {
      const base = { clientUuid: r.clientUuid, operation: r.operation };
      try {
        if (sha256(raw) !== r.checksum.replace(/^sha256:/, '')) {
          results.push({ ...base, status: 'REJECTED', error: 'Checksum mismatch: payload corrupted in transit' });
          continue;
        }
        if (r.operation === 'CREATE') {
          const existing = await this.repo.findOne({ where: { clientUuid: r.clientUuid } });
          if (existing) {
            results.push({ ...base, status: 'ALREADY_SYNCED', farmerId: existing.id });
            continue;
          }
          const input = await this.validateAs(RegisterFarmerDto, { ...raw, clientUuid: r.clientUuid, deviceId: dto.deviceId, clientTimestamp: r.clientUpdatedAt });
          const { farmer, warnings } = await this.register(user, input, mobile, { source: 'OFFLINE_SYNC' });
          results.push({ ...base, status: 'CREATED', farmerId: farmer.id, warnings });
          continue;
        }

        const f = await this.getScoped(user, r.farmerId as string);
        const clientAt = parseStamp(r.clientUpdatedAt);
        if (f.updatedAt > clientAt) {
          await this.audit.record(user, 'SYNC_CONFLICT_SERVER_WINS', f.id, { deviceId: dto.deviceId, clientUpdatedAt: r.clientUpdatedAt, serverUpdatedAt: stamp(f.updatedAt) }, mobile);
          results.push({ ...base, status: 'CONFLICT_SERVER_WINS', farmerId: f.id, server: await this.toFrontend(f) });
          continue;
        }
        if (r.operation === 'UPDATE') {
          const data = await this.validateAs(UpdateFarmerDto, { ...raw, clientTimestamp: r.clientUpdatedAt });
          await this.ds.transaction(async m => {
            await this.applyUpdate(f, data, m);
            await this.audit.record(user, 'FARMER_UPDATED_OFFLINE_SYNC', f.id, { deviceId: dto.deviceId, new: raw }, mobile, m);
          });
          results.push({ ...base, status: 'UPDATED', farmerId: f.id });
        } else {
          if (f.approvalLevel !== PENDING_KEBELE) throw Errors.conflict('Only pending records can be deleted');
          await this.ds.transaction(async m => {
            const requests = await this.softDelete(f, m, user);
            await this.audit.record(user, 'FARMER_DELETED_OFFLINE_SYNC', f.id, { deviceId: dto.deviceId, deletedRequests: requests }, mobile, m);
          });
          results.push({ ...base, status: 'DELETED', farmerId: f.id });
        }
      } catch (err: any) {
        const body = typeof err?.getResponse === 'function' ? err.getResponse() : null;
        const details = err?.details ?? (body && typeof body === 'object' ? body.details : undefined);
        results.push({
          ...base, status: 'FAILED', error: err?.message || 'Sync failed',
          details: Array.isArray(details) && details.every((d: any) => d && d.field) ? details.map((d: any) => `${d.field}: ${d.message}`) : details
        });
      }
    }
    const summary = results.reduce((s: Record<string, number>, x) => ({ ...s, [x.status]: (s[x.status] || 0) + 1 }), {});
    return { syncedAt: nowStamp(), deviceId: dto.deviceId, summary, results };
  }

  /** Farmers by id list (helper for other modules). */
  findByIds(ids: string[]) {
    return ids.length ? this.repo.find({ where: { id: In(ids), deleted: false } }) : Promise.resolve([]);
  }
}
