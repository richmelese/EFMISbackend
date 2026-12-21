import { Injectable, Optional } from '@nestjs/common';
import { AgronomyService } from '../agronomy/agronomy.service';
import { recommendationChanges } from '../demand/recommendation-changes';
import { approvalLevelSql } from './approval-level';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { pointInGeometry, type AreaGeometry } from '../../common/utils/area-geo';
import { Brackets, DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { Farmer } from './entities/farmer.entity';
import { Farm } from './entities/farm.entity';
import { FarmerDemand } from './entities/farmer-demand.entity';
import { FarmerPayment } from './entities/farmer-payment.entity';
import { RecommendationService } from '../demand/recommendation.service';
import { DemandSubmission, submissionId } from '../demand/entities/demand-submission.entity';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { Season } from '../seasons/entities/season.entity';
import {
  DeleteFarmerDto, FarmerLookupDto, FarmInputDto, ListFarmersQueryDto, RecordFarmerRepaymentDto, RegisterFarmerDto, RemoveFarmDto, SyncFarmersDto, UpdateFarmDto, UpdateFarmerDto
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
import { AtiCheck, ageGroupFromDob, ATI_MESSAGES, LandCheck, NO_FAYDA_MESSAGE, normalizeFaydaId, validFaydaFormat } from './verification-rules';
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

export const EDITABLE_LEVELS = ['Pending Kebele Review', 'Returned for Revision', 'Partially Approved • Revision Requested', 'Rejected by Kebele'];
export const PENDING_KEBELE = 'Pending Kebele Review';
const OPEN_REQUEST_STATUSES = ['DRAFT', 'SUBMITTED', 'REVISION_REQUESTED'];

const FARM_ID_LOCK = 4_242_101;
const PLOT_ID_LOCK = 4_242_102;

interface MaxFarmSize {
  default: number;
  byRegion?: Record<string, number>;
}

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

export function irrigationOf(access?: boolean, type?: string, detail?: string): Pick<Farm, 'irrigation' | 'irrigationType' | 'irrigationDetail'> {
  if (!access) return { irrigation: false, irrigationType: null, irrigationDetail: null };
  const text = (type || '').trim();
  const known = ['River', 'Dam', 'Well', 'Other'].find(t => t.toLowerCase() === text.toLowerCase());
  if (known) return { irrigation: true, irrigationType: known, irrigationDetail: detail?.trim().slice(0, 120) || null };
  const kind = /river|canal|stream/i.test(text) ? 'River' : /dam/i.test(text) ? 'Dam' : /well|borehole/i.test(text) ? 'Well' : 'Other';
  return { irrigation: true, irrigationType: kind, irrigationDetail: text ? text.slice(0, 120) : null };
}

const faydaView = (r: FaydaRecord): FaydaPersonDto => ({
  firstName: r.firstName, middleName: r.middleName, lastName: r.lastName, gender: r.gender, dateOfBirth: r.dateOfBirth,
  ageGroup: ageGroupFromDob(r.dateOfBirth), nationalIdNumber: r.nationalIdNumber
});

export interface UploadedDoc {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

@Injectable()
export class FarmersService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Farmer) readonly repo: Repository<Farmer>,
    @InjectRepository(Farm) readonly farmRepo: Repository<Farm>,
    @InjectRepository(FarmerDemand) readonly demandRepo: Repository<FarmerDemand>,
    @InjectRepository(FarmerPayment) private readonly paymentRepo: Repository<FarmerPayment>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly workflow: WorkflowService,
    private readonly verification: FarmerVerificationService,
    private readonly hierarchy: HierarchyService,
    private readonly recommendations: RecommendationService,
    @Optional() private readonly agronomy: AgronomyService | undefined,
    private readonly events: DomainEvents
  ) {}


  anomalyThreshold(): Promise<number> {
    return this.settings.get<number>('anomalyThresholdPct', RULES.anomalyThresholdPct);
  }

  async maxFarmSizeHa(regionId: string): Promise<number> {
    const s = await this.settings.get<MaxFarmSize | null>('maxFarmSizeHa', null);
    return s?.byRegion?.[regionId] ?? s?.default ?? RULES.defaultMaxFarmSizeHa;
  }

  async recommendedQtl(type: string, farmSizeHa: number, regionId: string | null): Promise<number> {
    return this.recommendations.recommendedQtl(await this.recommendations.ratesForRegion(regionId), type, farmSizeHa);
  }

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


  async demandsOf(farmerId: string, manager?: EntityManager): Promise<FarmerDemand[]> {
    return (manager ? manager.getRepository(FarmerDemand) : this.demandRepo).find({ where: { farmerId }, order: { id: 'ASC' } });
  }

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
      pcId: f.pcId ?? null,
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
        status: d.status, reviewComment: d.reviewComment || undefined, basis: d.basis ?? null, recommendedAt: stamp(d.recommendedAt)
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
      approvalLevel: f.approvalLevel || 'Pending Kebele Review',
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

  async manyToFrontend(rows: Farmer[]): Promise<FarmerViewDto[]> {
    const thresholdPct = await this.anomalyThreshold();
    const farms = await this.farmsOf(rows.filter(r => !r.farms).map(r => r.id));
    const ids = rows.map(r => r.id);
    const seasonMap = new Map<string, string>();
    const levelMap = new Map<string, string>();
    if (ids.length > 0) {
      const sRows = await this.ds.query(
        `SELECT DISTINCT ON (ds.farmer_id)
           ds.farmer_id,
           coalesce(s.name, ds.season_id) as season,
           COALESCE(
             (
               SELECT CASE p.unit_type
                 WHEN 'REGION' THEN 'Region Approved'
                 WHEN 'ZONE' THEN 'Zone Approved'
                 WHEN 'WOREDA' THEN 'Woreda Approved'
               END
               FROM demand_package_members pm
               JOIN demand_packages p ON p.id = pm.package_id AND p.status = 'APPROVED'
               WHERE pm.farmer_id = ds.farmer_id AND p.season_id = ds.season_id
               ORDER BY CASE p.unit_type WHEN 'REGION' THEN 3 WHEN 'ZONE' THEN 2 WHEN 'WOREDA' THEN 1 ELSE 0 END DESC
               LIMIT 1
             ),
             CASE ds.status
               WHEN 'KEBELE_APPROVED' THEN 'Kebele Approved'
               WHEN 'REVISION_REQUESTED' THEN 'Returned for Revision'
               WHEN 'REJECTED' THEN 'Rejected by Kebele'
               WHEN 'PARTIALLY_APPROVED' THEN 'Partially Approved • Revision Requested'
               WHEN 'SUBMITTED' THEN 'Pending Kebele Review'
               WHEN 'DRAFT' THEN 'Draft'
               ELSE 'Pending Kebele Review'
             END
           ) as approval_level
         FROM demand_submissions ds
         LEFT JOIN seasons s ON s.id = ds.season_id
         WHERE ds.farmer_id = ANY($1)
         ORDER BY ds.farmer_id, coalesce(s.is_current, false) DESC, ds.created_at DESC`,
        [ids]
      );
      for (const r of sRows) {
        seasonMap.set(r.farmer_id, r.season);
        levelMap.set(r.farmer_id, r.approval_level);
      }
    }
    const defaultSeason = (await this.settings.currentSeason()) || 'Meher 2026';
    return Promise.all(
      rows.map(f => {
        const enrichedSeason = f.season || seasonMap.get(f.id) || defaultSeason;
        const enrichedLevel = f.approvalLevel || levelMap.get(f.id) || 'Pending Kebele Review';
        const farmerWithFarms = f.farms
          ? ({ ...f, season: enrichedSeason, approvalLevel: enrichedLevel } as Farmer)
          : ({ ...f, farms: farms.get(f.id), season: enrichedSeason, approvalLevel: enrichedLevel } as Farmer);
        return this.toFrontend(farmerWithFarms, { thresholdPct });
      })
    );
  }

  async getDerivedApprovalLevel(farmerId: string, m?: EntityManager): Promise<string> {
    const [row] = await (m ?? this.ds).query(`SELECT ${approvalLevelSql('$1')} AS approval_level`, [farmerId]);
    return row?.approval_level || 'Pending Kebele Review';
  }

  async getRow(id: string, manager?: EntityManager): Promise<Farmer> {
    if (!id) throw Errors.notFound('Farmer');
    const f = await (manager ? manager.getRepository(Farmer) : this.repo).findOne({ where: { id, deleted: false } });
    if (!f) throw Errors.notFound('Farmer');
    f.approvalLevel = await this.getDerivedApprovalLevel(id, manager);
    return f;
  }

  unitOf(f: Farmer): UnitRef {
    return { regionId: f.regionId, zoneId: f.zoneId, woredaId: f.woredaId, kebeleId: f.kebeleId };
  }

  async scopedRow(user: AuthUser, id: string, manager?: EntityManager): Promise<Farmer> {
    return this.getScoped(user, id, manager);
  }

  private async getScoped(user: AuthUser, id: string, manager?: EntityManager): Promise<Farmer> {
    const f = await this.getRow(id, manager);
    assertInScope(user, { ...this.unitOf(f), path: await this.hierarchy.adminUnits.pathOf(f.adminUnitId) }, 'farmer');
    return f;
  }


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
      const levels = q.approvalLevel.split(',').map(s => s.trim()).filter(Boolean);
      qb.andWhere(`
        COALESCE(
          (
            SELECT CASE p.unit_type
              WHEN 'REGION' THEN 'Region Approved'
              WHEN 'ZONE' THEN 'Zone Approved'
              WHEN 'WOREDA' THEN 'Woreda Approved'
            END
            FROM demand_package_members pm
            JOIN demand_packages p ON p.id = pm.package_id AND p.status = 'APPROVED'
            WHERE pm.farmer_id = f.id
            ORDER BY CASE p.unit_type WHEN 'REGION' THEN 3 WHEN 'ZONE' THEN 2 WHEN 'WOREDA' THEN 1 ELSE 0 END DESC
            LIMIT 1
          ),
          (
            SELECT CASE ds.status
              WHEN 'KEBELE_APPROVED' THEN 'Kebele Approved'
              WHEN 'REVISION_REQUESTED' THEN 'Returned for Revision'
              WHEN 'REJECTED' THEN 'Rejected by Kebele'
               WHEN 'PARTIALLY_APPROVED' THEN 'Partially Approved • Revision Requested'
              WHEN 'SUBMITTED' THEN 'Pending Kebele Review'
              WHEN 'DRAFT' THEN 'Draft'
              ELSE 'Pending Kebele Review'
            END
            FROM demand_submissions ds
            LEFT JOIN seasons s ON s.id = ds.season_id
            WHERE ds.farmer_id = f.id
            ORDER BY coalesce(s.is_current, false) DESC, ds.created_at DESC
            LIMIT 1
          ),
          'Pending Kebele Review'
        ) IN (:...approvalLevels)
      `, { approvalLevels: levels });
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

  async recommendation(farmSizeHa: unknown, kebeleId?: string, crop?: string, lat?: string | number, lon?: string | number, seasonId?: string, previousCrops?: string[], irrigated?: boolean) {
    const ha = Number(farmSizeHa) || 0;
    const coords =
      lat !== undefined && lon !== undefined && !isNaN(Number(lat)) && !isNaN(Number(lon))
        ? { lat: Number(lat), lon: Number(lon) }
        : undefined;

    const res = await this.recommendations.previewRecommendation(ha, kebeleId, crop, coords, seasonId, previousCrops, { irrigated });
    return {
      ...res,
      anomalyThresholdPct: await this.anomalyThreshold()
    };
  }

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

  existingFarmerInfo(user: AuthUser, row: { id: string; name: string; kebele: string; adminUnitId: string }): Promise<ExistingFarmerDto> {
    return this.existing(user, row) as Promise<ExistingFarmerDto>;
  }

  private async existing(user: AuthUser, row: { id: string; name: string; kebele: string; adminUnitId: string } | null): Promise<ExistingFarmerDto | null> {
    if (!row) return null;
    const path = await this.hierarchy.adminUnits.pathOf(row.adminUnitId);
    return { id: row.id, name: row.name, kebele: row.kebele, inScope: inScope(user, { kebeleId: row.adminUnitId, path }) };
  }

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

  async findOne(user: AuthUser, id: string, ctx: RequestContext) {
    const f = await this.getScoped(user, id);
    await this.audit.record(user, 'SENSITIVE_DATA_VIEWED', f.id, { record: 'FARMER' }, { ...ctx, unitId: f.adminUnitId });
    return { ...(await this.toFrontend(f)), deliveries: await this.deliveriesOf(f.id) };
  }

  /** What the cooperative allocated to this farmer per season, and whether it was physically handed over. */
  private async deliveriesOf(farmerId: string) {
    const rows: Array<Record<string, any>> = await this.ds.query(
      `SELECT season, npsb_qtl, urea_qtl, other_qtl, handed_over_at, handed_over_by
         FROM farmer_allocations WHERE farmer_id = $1 ORDER BY season DESC`,
      [farmerId]
    );
    return rows.map(r => ({
      season: r.season as string,
      npsbQtl: Number(r.npsb_qtl) || 0,
      ureaQtl: Number(r.urea_qtl) || 0,
      otherQtl: Number(r.other_qtl) || 0,
      handedOverAt: stamp(r.handed_over_at),
      handedOverBy: (r.handed_over_by as string | null) ?? null
    }));
  }

  /** Recalculates the recommended amounts with the same calculation as the form, and keeps what it was based on. */
  async recalculateDemand(user: AuthUser, id: string, ctx: RequestContext) {
    const f = await this.getScoped(user, id);
    this.assertEditable(f);
    await this.ds.transaction(async m => {
      await this.refreshDemands(f.id, m);
      await this.audit.record(user, 'FARMER_DEMAND_RECALCULATED', f.id, null, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return this.toFrontend(await this.getScoped(user, id));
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


  private async nextFarmId(m: EntityManager): Promise<string> {
    await m.query('SELECT pg_advisory_xact_lock($1)', [FARM_ID_LOCK]);
    const year = new Date().getFullYear();
    const rows: Array<{ id: string }> = await m.query('SELECT id FROM farmers WHERE id LIKE $1 ORDER BY id DESC LIMIT 1', [`FARM-${year}-%`]);
    const next = rows.length ? parseInt(rows[0].id.split('-')[2], 10) + 1 : 1;
    return `FARM-${year}-${String(next).padStart(5, '0')}`;
  }

  private async nextPlotId(m: EntityManager): Promise<string> {
    await m.query('SELECT pg_advisory_xact_lock($1)', [PLOT_ID_LOCK]);
    const year = new Date().getFullYear();
    const rows: Array<{ id: string }> = await m.query('SELECT id FROM farms WHERE id LIKE $1 ORDER BY id DESC LIMIT 1', [`PLOT-${year}-%`]);
    const next = rows.length ? parseInt(rows[0].id.split('-')[2], 10) + 1 : 1;
    return `PLOT-${year}-${String(next).padStart(5, '0')}`;
  }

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

  /** A new request may only use fertilizer types that are switched on in Admin > Agronomy. */
  private async assertFertilizerCodes(lines: Array<{ type: string }>): Promise<void> {
    if (!lines.length || !this.agronomy) return;
    const active = new Set((await this.agronomy.activeFertilizers()).map(f => f.code));
    const unknown = lines.find(l => !active.has(l.type === 'NPS_B' ? 'NPSB' : l.type));
    if (unknown) {
      const message = `Fertilizer ${unknown.type} is not available. Choose one of: ${[...active].join(', ')}.`;
      throw Errors.unprocessable(message, [{ field: 'demands', message }]);
    }
  }

  /** A farm's GPS point must lie inside the closest admin-unit outline at or above the farmer's unit (when one exists). */
  private async assertGpsInside(unitId: string, gps: { lat: number; lng: number } | null | undefined, m: EntityManager = this.ds.manager): Promise<void> {
    if (!gps) return;
    const [row] = (await m.query(
      `SELECT b.geometry, a.name FROM admin_unit_boundaries b JOIN admin_units a ON a.id = b.unit_id
       WHERE a.path @> (SELECT path FROM admin_units WHERE id = $1) ORDER BY nlevel(a.path) DESC LIMIT 1`,
      [unitId]
    )) as Array<{ geometry: AreaGeometry; name: string }>;
    if (row && !pointInGeometry(gps.lng, gps.lat, row.geometry)) {
      const message = `The GPS point is outside ${row.name}. Pick a location inside it.`;
      throw Errors.unprocessable(message, [{ field: 'gps', message }]);
    }
  }

  private async assertArea(regionId: string, sizes: number[], field = 'farmSizeHa'): Promise<void> {
    const max = await this.maxFarmSizeHa(regionId);
    const total = round(sizes.reduce((s, x) => s + x, 0));
    if (sizes.some(x => !(x > 0)) || total > max) {
      const message = `Farm size must be greater than zero and at most ${max} ha in total`;
      throw Errors.unprocessable(message, [{ field, message }]);
    }
  }

  async register(user: AuthUser, input: RegisterFarmerDto, ctx: RequestContext, opts: { source?: 'ONLINE' | 'OFFLINE_SYNC' } = {}) {
    const source = opts.source || 'ONLINE';
    const kebeleId = input.kebeleId || user.kebeleId;
    if (!kebeleId) throw Errors.badRequest('kebeleId is required');
    const k = await this.kebelePlace(kebeleId);
    assertInScope(user, { regionId: k.regionId, zoneId: k.zoneId, woredaId: k.woredaId, kebeleId, path: k.path }, 'kebele');
    const maxHa = await this.maxFarmSizeHa(k.regionId);
    input.farmSizeHa = round(input.farmSizeHa);
    for (const f of input.extraFarms ?? []) f.sizeHa = round(f.sizeHa);
    const extras = input.extraFarms ?? [];
    const totalHa = round(input.farmSizeHa + extras.reduce((s, f) => s + f.sizeHa, 0));

    const fullName = [input.firstName, input.middleName, input.lastName].filter(Boolean).join(' ').trim();
    const errors: Array<{ field: string; message: string }> = [];
    if (fullName.length < RULES.minFarmerNameLength) errors.push({ field: 'firstName', message: 'Farmer name must be provided (minimum 3 characters)' });
    if (!RULES.phoneRegex.test(input.phone || '')) errors.push({ field: 'phone', message: 'Phone number must be valid Ethiopian format (09XXXXXXXX or 07XXXXXXXX)' });
    if (input.phoneSecondary && !RULES.phoneRegex.test(input.phoneSecondary)) errors.push({ field: 'phoneSecondary', message: 'Secondary phone must be valid Ethiopian format' });
    if (input.telebirrPhone && !RULES.phoneRegex.test(input.telebirrPhone)) errors.push({ field: 'telebirrPhone', message: 'TeleBirr number must be valid Ethiopian format (09XXXXXXXX or 07XXXXXXXX)' });
    if (!(input.farmSizeHa > 0) || totalHa > maxHa) {
      errors.push({ field: 'farmSizeHa', message: `Farm size must be greater than zero and at most ${maxHa} ha in total for ${k.region}` });
    }
    extras.forEach((f, i) => {
      if (!(f.sizeHa > 0)) errors.push({ field: `extraFarms[${i}].sizeHa`, message: 'Farm size must be greater than zero' });
    });
    if (errors.length) throw Errors.unprocessable('Farmer registration validation failed', errors);

    const checks = await this.identityChecks(user, input, k.unitId, fullName);
    const { faydaStatus, faydaRecord, land, ati } = checks;
    const threshold = await this.anomalyThreshold();
    const season = input.season || (await this.settings.currentSeason());
    let coop = input.cooperativeMember === false ? null : input.cooperative || null;
    let pcId: string | null = null;
    if (input.cooperativeMember !== false) {
      const pcs = (await this.ds.query(`SELECT id, name FROM admin_units WHERE type = 'PC' AND parent_id = $1 AND active ORDER BY sort, name`, [k.unitId])) as Array<{ id: string; name: string }>;
      if (input.pcId) {
        const pc = pcs.find(p => p.id === input.pcId);
        if (!pc) throw Errors.unprocessable('Farmer registration validation failed', [{ field: 'pcId', message: 'This cooperative is not in the farmer kebele' }]);
        pcId = pc.id;
        coop = pc.name;
      } else if (pcs.length === 1) {
        pcId = pcs[0].id;
        coop = pcs[0].name;
      }
    }

    const demandInput = input.demands && input.demands.length
      ? input.demands
      : [{ type: 'NPSB', requestedQtl: input.reqNpsb }, { type: 'UREA', requestedQtl: input.reqUrea }].filter(d => d.requestedQtl !== undefined && d.requestedQtl !== null);
    await this.assertFertilizerCodes(demandInput);
    // The same calculation the form shows (crop, soil and weather at the farm, last season's crops), kept with its basis.
    const regionRates = await this.recommendations.ratesForRegion(k.regionId);
    const rec = await this.recommendations.previewRecommendation(
      totalHa, k.unitId, input.targetCrop, (() => { const g = [input.gps, ...extras.map(f => f.gps)].find(x => !!x); return g ? { lat: g.lat, lon: g.lng } : undefined; })(),
      season, [...new Set([...(input.crops ?? []), ...extras.flatMap(f => f.crops ?? [])])], { irrigated: !!input.irrigationAccess || extras.some(f => !!f.irrigation), waitMs: 8000 }
    );
    const recommendedAt = new Date();
    const lines = demandInput.map(d => {
      const recommended = rec.recommendedQtl[d.type === 'NPS_B' ? 'NPSB' : d.type] ?? this.recommendations.recommendedQtl(regionRates, d.type, totalHa);
      const requested = Number(d.requestedQtl);
      return { type: d.type, requestedQtl: round(requested), recommendedQtl: recommended, approvedQtl: null, status: this.classifyDemand(requested, recommended, threshold), basis: rec.basis as unknown as Record<string, any>, recommendedAt };
    });
    const anomalies = lines.filter(l => l.status === 'FLAGGED_ANOMALY');
    // A phone without signal sends its own estimate: say which amounts the server's calculation changed.
    const recChanges = recommendationChanges(
      demandInput.map(d => ({ fertilizerType: d.type, recommendedQtl: (d as { recommendedQtl?: number }).recommendedQtl })),
      lines.map(l => ({ fertilizerType: l.type, recommendedQtl: l.recommendedQtl }))
    );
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
        cooperative: coop, pcId, targetCrop: input.targetCrop || null,
        submissionDate: today(),
        daUserId: user.role === 'DA' ? user.id : null, daName,
        creditScore: null, creditArrearsEtb: 0,
        telebirrPhone: input.telebirrPhone?.trim() || input.phone,
        cbeAccount: input.cbeAccount?.trim() || null,
        notes: anomalies.length
          ? `Anomaly flagged: ${anomalies.map(a => a.type).join(', ')} exceeds NSIS recommended rate by more than ${threshold}%.`
          : input.notes || null,
        consentGiven: !!input.consent,
        source, clientUuid: input.clientUuid || null, deviceId: input.deviceId || null,
        ...timestamps
      });
      await this.assertGpsInside(k.unitId, input.gps, m);
      await m.getRepository(Farm).insert({
        id: await this.nextPlotId(m), farmerId: id, landCertNumber: input.landCertNumber?.trim() || null, landCertStatus: land?.status === 'VERIFIED' ? 'VERIFIED' : 'PENDING',
        sizeHa: input.farmSizeHa, tenure: input.landTenure || null, ...irrigationOf(input.irrigationAccess, input.irrigationType, input.irrigationDetail),
        gpsLat: input.gps?.lat ?? null, gpsLng: input.gps?.lng ?? null, crops: input.crops || [], ...timestamps
      });
      for (const [i, f] of extras.entries()) {
        await this.assertGpsInside(k.unitId, f.gps, m);
        await m.getRepository(Farm).insert({
          id: await this.nextPlotId(m), farmerId: id, landCertNumber: f.landCertNumber?.trim() || null, landCertStatus: checks.extraLands[i]?.status === 'VERIFIED' ? 'VERIFIED' : 'PENDING',
          sizeHa: f.sizeHa, tenure: f.tenure || null, ...irrigationOf(f.irrigation, f.irrigationType, f.irrigationDetail),
          gpsLat: f.gps?.lat ?? null, gpsLng: f.gps?.lng ?? null, crops: f.crops || [], ...timestamps
        });
      }
      if (lines.length) {
        const seasonRow = await m.getRepository(Season).findOne({
          where: [{ name: season }, { id: season }]
        });
        if (seasonRow?.status === 'ON_HOLD') {
          throw Errors.conflict(
            `Season ${seasonRow.name} is currently ON HOLD${seasonRow.holdReason ? `: ${seasonRow.holdReason}` : ''}. Demand submissions are paused.`
          );
        }
        if (seasonRow?.status === 'CLOSED') {
          throw Errors.conflict(`Season ${seasonRow.name} is CLOSED and no longer accepts demand submissions.`);
        }
        await m.getRepository(FarmerDemand).insert(lines.map(l => ({ ...l, farmerId: id })));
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
        await this.audit.record(user, 'FARMER_REGISTERED', id, { new: { name: out.name, kebele: out.kebele, farms: out.farms, demands: out.demands }, manuallyVerified: Object.entries(input.manualChecks ?? {}).filter(([, v]) => v === true).map(([k]) => k) }, unitCtx, m);
        await this.notifications.notify({
          role: 'KEBELE', unitId: out.kebeleId, title: 'New farmer demand submitted', message: `${out.name} (${out.id}) is pending kebele review`, link: '/kebele/pending'
        }, m);
      } else {
        await this.audit.record(user, 'FARMER_REGISTRATION_OFFLINE_SYNC', id, { deviceId: input.deviceId, enteredAt: input.clientTimestamp }, { ...unitCtx, source: 'MOBILE' }, m);
      }
      return out;
    });

    return { farmer, warnings: [...checks.warnings, ...recChanges] };
  }

  private async identityChecks(user: AuthUser, input: RegisterFarmerDto, kebeleId: string, fullName: string) {
    const faydaId = input.faydaId ? normalizeFaydaId(input.faydaId) : null;
    const cert = input.landCertNumber?.trim() || null;
    const extraCerts = (input.extraFarms ?? []).map(f => f.landCertNumber?.trim() || null);
    const given = [cert, ...extraCerts].filter((c): c is string => !!c);
    const repeated = given.find((c, i) => given.indexOf(c) !== i);
    if (repeated) throw Errors.unprocessable(`The land certificate ${repeated} is used on more than one farm`, [{ field: 'landCertNumber', message: 'Each farm needs its own land certificate' }]);
    for (const [i, c] of extraCerts.entries()) {
      const dupExtra = c ? await this.findActive('cert', c) : null;
      if (dupExtra) {
        throw Errors.conflict('Land certificate number is already registered (duplicate registration)', {
          field: `extraFarms[${i}].landCertNumber`, existingFarmer: await this.existing(user, dupExtra)
        });
      }
    }
    const dupCert = cert ? await this.findActive('cert', cert) : null;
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
    const manual = input.manualChecks ?? {};
    if (manual.fayda === true) {
      // Confirmed by hand. A number, when given, must still look like a Fayda number and must not belong to another farmer (checked above).
      if (faydaId && !validFaydaFormat(faydaId)) throw Errors.unprocessable(FAYDA_MESSAGES.INVALID, [{ field: 'faydaId', message: FAYDA_MESSAGES.INVALID }]);
      logIds.push(await this.verification.manual('FAYDA', faydaId ?? 'no-fayda-id', { user }));
      faydaStatus = 'VERIFIED_ACTIVE';
      warnings.push('Fayda was marked as verified manually.');
    } else if (faydaId) {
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

    let land: LandCheck | null = null;
    if (manual.land === true) {
      logIds.push(await this.verification.manual('NRLAIS', cert ?? 'no-certificate', { user }));
      land = { status: 'VERIFIED', registeredAreaHa: input.farmSizeHa };
      warnings.push('The land certificate was marked as verified manually.');
    } else if (cert) {
      const landResult = await this.verification.land(cert, { user });
      land = landResult.check;
      logIds.push(landResult.logId);
      if (land.status === 'NOT_FOUND') throw Errors.unprocessable(land.message, [{ field: 'landCertNumber', message: land.message }]);
      if (land.status === 'UNAVAILABLE') warnings.push(land.message);
    }

    const extraLands: Array<LandCheck | null> = [];
    for (const [i, c] of extraCerts.entries()) {
      if (manual.land === true) {
        if (c) logIds.push(await this.verification.manual('NRLAIS', c, { user }));
        extraLands.push({ status: 'VERIFIED', registeredAreaHa: input.extraFarms![i].sizeHa });
      } else if (c) {
        const r = await this.verification.land(c, { user });
        logIds.push(r.logId);
        if (r.check.status === 'NOT_FOUND') throw Errors.unprocessable(r.check.message, [{ field: `extraFarms[${i}].landCertNumber`, message: r.check.message }]);
        if (r.check.status === 'UNAVAILABLE' && !warnings.includes(r.check.message)) warnings.push(r.check.message);
        extraLands.push(r.check);
      } else extraLands.push(null);
    }

    let ati: AtiCheck;
    if (manual.ati === true) {
      logIds.push(await this.verification.manual('ATI', faydaId ? `fayda:${faydaId}` : `name:${fullName}@${kebeleId}`, { user }));
      ati = { status: 'NO_MATCH' };
      warnings.push('The farmer registry (ATI) check was marked as verified manually.');
    } else {
      const atiResult = await this.verification.ati({ faydaId, fullName, kebeleId }, { user });
      ati = atiResult.check;
      logIds.push(atiResult.logId);
    }
    if (ati.status === 'REGISTERED_ELSEWHERE') throw Errors.conflict(ati.message, { field: 'faydaId', atiRecord: ati.record });
    if (ati.status === 'MATCH') {
      const linked = await this.findActive('ati', ati.record.atiFarmerId);
      if (linked) throw Errors.conflict(ATI_MESSAGES.LINKED, { field: 'faydaId', atiRecord: ati.record, existingFarmer: await this.existing(user, linked) });
    }
    if (ati.status === 'UNAVAILABLE') warnings.push(ati.message);

    return { faydaStatus, faydaRecord, land, extraLands, ati, logIds, warnings };
  }


  private assertEditable(f: Farmer): void {
    const level = f.approvalLevel || 'Pending Kebele Review';
    if (!EDITABLE_LEVELS.includes(level)) {
      throw Errors.conflict(`Record is "${level}" and can no longer be edited; request an amendment instead`);
    }
  }

  private async refreshDemands(farmerId: string, m: EntityManager, lines?: Array<{ type: string; requestedQtl: number }>): Promise<void> {
    const area = round((await this.farmsOf([farmerId], m)).get(farmerId)!.reduce((s, x) => s + x.sizeHa, 0));
    const farmer = await m.getRepository(Farmer).findOne({ where: { id: farmerId }, select: ['id', 'regionId', 'kebeleId', 'adminUnitId', 'targetCrop', 'season'] });
    const regionRates = await this.recommendations.ratesForRegion(farmer?.regionId);
    const farms = (await this.farmsOf([farmerId], m)).get(farmerId)!;
    const withGps = farms.find(x => x.gpsLat != null && x.gpsLng != null);
    const calculated = await this.recommendations.previewRecommendation(
      area, farmer?.kebeleId || farmer?.adminUnitId, farmer?.targetCrop, withGps ? { lat: Number(withGps.gpsLat), lon: Number(withGps.gpsLng) } : undefined,
      farmer?.season || (await this.settings.currentSeason()), [...new Set(farms.flatMap(x => x.crops || []))], { irrigated: farms.some(x => x.irrigation), waitMs: 8000 }
    );
    const basis = JSON.stringify(calculated.basis);
    const current = lines || (await this.demandsOf(farmerId, m)).map(d => ({ type: d.type, requestedQtl: d.requestedQtl }));
    const threshold = await this.anomalyThreshold();
    for (const d of current) {
      const rec = calculated.recommendedQtl[d.type === 'NPS_B' ? 'NPSB' : d.type] ?? this.recommendations.recommendedQtl(regionRates, d.type, area);
      await m.query(
        `INSERT INTO farmer_demands (farmer_id, type, requested_qtl, recommended_qtl, approved_qtl, status, basis, recommended_at) VALUES ($1, $2, $3, $4, NULL, $5, $6::jsonb, now())
         ON CONFLICT (farmer_id, type) DO UPDATE SET requested_qtl = EXCLUDED.requested_qtl, recommended_qtl = EXCLUDED.recommended_qtl,
         approved_qtl = NULL, status = EXCLUDED.status, review_comment = NULL, basis = EXCLUDED.basis, recommended_at = EXCLUDED.recommended_at`,
        [farmerId, d.type, round(d.requestedQtl), rec, this.classifyDemand(Number(d.requestedQtl), rec, threshold), basis]
      );
    }
  }

  private async touchFarmer(f: Farmer, set: Record<string, unknown>, m: EntityManager): Promise<void> {
    const res = await m.createQueryBuilder().update(Farmer).set(set)
      .where('id = :id AND version = :version AND deleted = false', { id: f.id, version: f.version }).execute();
    if (!res.affected) throw Errors.conflict('Record was modified by someone else. Reload and try again.', { serverVersion: f.version });
    await m.query(
      `UPDATE demand_submissions SET status = 'SUBMITTED', updated_at = now()
       WHERE farmer_id = $1 AND status IN ('REVISION_REQUESTED', 'DRAFT')
       AND season_id = (SELECT id FROM seasons WHERE is_current LIMIT 1)`,
      [f.id]
    );
  }

  private async applyUpdate(f: Farmer, data: UpdateFarmerDto, m: EntityManager): Promise<void> {
    this.assertEditable(f);
    if (data.phone && !RULES.phoneRegex.test(data.phone)) throw Errors.unprocessable('Phone number must be valid Ethiopian format (09XXXXXXXX or 07XXXXXXXX)');
    if (data.telebirrPhone && !RULES.phoneRegex.test(data.telebirrPhone)) {
      throw Errors.unprocessable('TeleBirr number must be valid Ethiopian format (09XXXXXXXX or 07XXXXXXXX)');
    }

    const farmSet: Partial<Farm> = {};
    if (data.farmSizeHa !== undefined) farmSet.sizeHa = round(data.farmSizeHa);
    if (data.landTenure !== undefined) farmSet.tenure = data.landTenure;
    if (data.irrigationAccess !== undefined) Object.assign(farmSet, irrigationOf(data.irrigationAccess, data.irrigationType, data.irrigationDetail));
    if (data.crops) farmSet.crops = data.crops;
    await this.assertGpsInside(f.adminUnitId, data.gps, m);
    if (data.gps) Object.assign(farmSet, { gpsLat: data.gps.lat, gpsLng: data.gps.lng });
    if (Object.keys(farmSet).length) {
      const farms = (await this.farmsOf([f.id], m)).get(f.id)!;
      if (farms.length !== 1) throw Errors.unprocessable('This farmer has several farms: edit each farm on the farmer profile');
      if (farmSet.sizeHa !== undefined) await this.assertArea(f.regionId, [farmSet.sizeHa]);
      await m.getRepository(Farm).update({ id: farms[0].id }, farmSet);
    }

    const fields = ['phone', 'phoneSecondary', 'telebirrPhone', 'cbeAccount', 'householdSize', 'educationLevel', 'primaryOccupation', 'cooperative', 'targetCrop', 'notes', 'ageGroup', 'gender'] as const;
    const set: Record<string, unknown> = {};
    for (const k of fields) if (data[k] !== undefined) set[k] = data[k] === '' ? null : data[k];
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
    if ((f.approvalLevel || 'Pending Kebele Review') !== PENDING_KEBELE) throw Errors.conflict('Only records pending kebele review can be deleted');
    const old = await this.toFrontend(f);
    await this.ds.transaction(async m => {
      const requests = await this.softDelete(f, m, user);
      await this.audit.record(user, 'FARMER_DELETED', f.id, { reason: dto.reason, old, deletedRequests: requests }, { ...ctx, unitId: f.adminUnitId }, m);
    });
    return { deleted: true, id: f.id };
  }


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
    await this.assertGpsInside(f.adminUnitId, dto.gps);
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
    await this.assertGpsInside(f.adminUnitId, dto.gps);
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


  private async validateAs<T extends object>(cls: new () => T, plain: Record<string, unknown>): Promise<T> {
    const obj = plainToInstance(cls, plain, { enableImplicitConversion: true });
    const errs = await validate(obj, { whitelist: true });
    if (errs.length) throw Errors.unprocessable('Request validation failed', errs.flatMap(e => flattenValidation(e)));
    return obj;
  }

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
          if ((f.approvalLevel || 'Pending Kebele Review') !== PENDING_KEBELE) throw Errors.conflict('Only pending records can be deleted');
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

  findByIds(ids: string[]) {
    return ids.length ? this.repo.find({ where: { id: In(ids), deleted: false } }) : Promise.resolve([]);
  }

  async creditPayments(user: AuthUser, id: string) {
    const f = await this.getScoped(user, id);
    const payments = await this.paymentRepo.find({ where: { farmerId: f.id }, order: { createdAt: 'DESC' } });
    const totalPaidEtb = round(payments.filter(p => p.paymentStatus === 'PAID').reduce((s, p) => s + p.totalEtb, 0), 2);
    const totalCreditIssuedEtb = round(payments.filter(p => p.paymentStatus === 'CREDIT_AUTHORIZED').reduce((s, p) => s + p.totalEtb, 0), 2);
    const totalRepaidEtb = round(payments.filter(p => p.kind === 'ARREARS_REPAYMENT').reduce((s, p) => s + p.totalEtb, 0), 2);
    return {
      farmerId: f.id,
      creditScore: f.creditScore,
      creditArrearsETB: Number(f.creditArrearsEtb || 0),
      telebirrPhone: f.telebirrPhone,
      cbeAccount: f.cbeAccount,
      summary: { totalPaidEtb, totalCreditIssuedEtb, totalRepaidEtb },
      payments: payments.map(p => ({
        id: p.id,
        allocationId: p.allocationId,
        season: p.season,
        kind: p.kind,
        paymentMethod: p.paymentMethod,
        paymentStatus: p.paymentStatus,
        paymentReference: p.paymentReference,
        fertilizerAmountEtb: p.fertilizerAmountEtb,
        arrearsSettledEtb: p.arrearsSettledEtb,
        totalEtb: p.totalEtb,
        npsbQtl: p.npsbQtl,
        ureaQtl: p.ureaQtl,
        otherQtl: p.otherQtl,
        notes: p.notes,
        recordedBy: p.recordedBy,
        createdAt: stamp(p.createdAt)
      }))
    };
  }

  async recordRepayment(user: AuthUser, id: string, dto: RecordFarmerRepaymentDto, ctx: RequestContext) {
    const f = await this.getScoped(user, id);
    const amount = round(Number(dto.amountEtb), 2);
    if (!(amount > 0)) throw Errors.unprocessable('Repayment amount must be greater than 0');
    const seasonName = (await this.settings.currentSeason()) || 'Meher 2026';

    await this.ds.transaction(async m => {
      const farmerRepo = m.getRepository(Farmer);
      const locked = await farmerRepo.findOne({ where: { id: f.id, deleted: false }, lock: { mode: 'pessimistic_write' } });
      if (!locked) throw Errors.notFound('Farmer');
      const currentArrears = round(Number(locked.creditArrearsEtb || 0), 2);
      if (currentArrears <= 0) throw Errors.unprocessable('This farmer has no outstanding credit arrears to repay');
      if (amount > currentArrears + 0.01) {
        throw Errors.unprocessable(`Repayment (${amount.toLocaleString('en-US')} ETB) exceeds outstanding arrears (${currentArrears.toLocaleString('en-US')} ETB)`);
      }

      const settled = Math.min(amount, currentArrears);
      const remainingArrears = round(Math.max(0, currentArrears - settled), 2);
      const nextScore = remainingArrears === 0 ? Math.min(850, (locked.creditScore ?? 700) + 15) : locked.creditScore;

      let ref = dto.paymentReference?.trim();
      if (!ref) {
        if (dto.paymentMethod === 'CASH') {
          const [seq] = await m.query(`SELECT nextval('farmer_receipt_seq') AS n`);
          ref = `RCP-${new Date().getUTCFullYear()}-${String(seq.n).padStart(6, '0')}`;
        } else if (dto.paymentMethod === 'TELEBIRR') {
          ref = `TB-SIM-${new Date().getUTCFullYear()}-${String(Math.floor(100000 + Math.random() * 900000))}`;
        } else {
          ref = `CBE-REP-${new Date().getUTCFullYear()}-${String(Math.floor(100000 + Math.random() * 900000))}`;
        }
      }

      await farmerRepo.update({ id: locked.id }, { creditArrearsEtb: remainingArrears, ...(nextScore !== undefined ? { creditScore: nextScore } : {}) });
      const payId = `FP-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
      await m.getRepository(FarmerPayment).insert({
        id: payId,
        farmerId: locked.id,
        allocationId: null,
        season: seasonName,
        kind: 'ARREARS_REPAYMENT',
        paymentMethod: dto.paymentMethod,
        paymentStatus: 'PAID',
        paymentReference: ref,
        fertilizerAmountEtb: 0,
        arrearsSettledEtb: settled,
        totalEtb: settled,
        npsbQtl: 0,
        ureaQtl: 0,
        otherQtl: 0,
        notes: dto.notes?.trim() || 'Credit arrears repayment',
        recordedBy: user.name ?? user.id
      });

      const fin = await this.settings.get<Record<string, any>>('financialSummary', {}, m);
      await this.settings.set(
        'financialSummary',
        {
          ...(fin || {}),
          repaymentsCollectedETB: round(Number(fin?.repaymentsCollectedETB || 0) + settled, 2),
          ...(dto.paymentMethod === 'TELEBIRR' ? { telebirrPaymentsETB: round(Number(fin?.telebirrPaymentsETB || 0) + settled, 2) } : {})
        },
        user.name ?? user.id,
        m
      );

      await this.audit.record(
        user,
        'FARMER_CREDIT_REPAYMENT',
        locked.id,
        { old: { creditArrearsEtb: currentArrears }, new: { creditArrearsEtb: remainingArrears }, amountEtb: settled, paymentMethod: dto.paymentMethod, paymentReference: ref },
        { ...ctx, unitId: locked.adminUnitId },
        m
      );
    });

    return this.creditPayments(user, f.id);
  }
}
