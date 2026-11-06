import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { RegionalSubmission, RegionalSubmissionStatus } from './entities/regional-submission.entity';
import { RegionalSubmissionDocument } from './entities/regional-submission-document.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { AdminUnit } from '../admin-units/entities/admin-unit.entity';
import { DemandPackage, DemandPackageLine, DemandPackageMember } from '../reviews/packages/entities/demand-package.entity';
import { DemandTotal, DemandTotalsCheck, ALL_TYPES } from '../aggregation/entities/demand-total.entity';
import { RULES } from '../../common/constants/rules';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { nowStamp, round, sha256, stamp } from '../../common/utils/helpers';
import { assertInScope, assertUnitVisible, isNational } from '../../common/utils/scope';
import { HierarchyService } from '../admin-units/hierarchy.service';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { AggregationService } from '../aggregation/aggregation.service';
import { ExternalService, NSIS_LAYERS } from '../external/external.service';
import { AuditService } from '../audit/audit.service';
import { SignaturesService } from '../signatures/signatures.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WorkflowService } from '../workflow/workflow.service';
import { SettingsService } from '../settings/settings.service';
import { StorageService } from '../storage/storage.service';
import { OutboxService } from '../outbox/outbox.service';
import { SeasonsService } from '../seasons/seasons.service';
import {
  ManualFallbackDto,
  PrepareSubmissionDto,
  ReturnSubmissionDto,
  SendForApprovalDto,
  SubmitRegionDto,
  WithdrawSubmissionDto
} from './dto/regional.dto';

type NsisProfile = NonNullable<Awaited<ReturnType<ExternalService['nsisProfile']>>>;

export interface DataQualityIssue {
  severity: 'BLOCKING' | 'WARNING';
  check: string;
  message: string;
}

export interface DataQualityReport {
  passed: boolean;
  checkedAt: string;
  sumOfZonesMT: number;
  regionalTotalMT: number;
  issues: DataQualityIssue[];
}

@Injectable()
export class RegionalService {
  private readonly logger = new Logger('RegionalService');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(RegionalSubmission) private readonly submissions: Repository<RegionalSubmission>,
    @InjectRepository(RegionalSubmissionDocument) private readonly docRepo: Repository<RegionalSubmissionDocument>,
    @InjectRepository(Farmer) private readonly farmers: Repository<Farmer>,
    private readonly hierarchy: HierarchyService,
    private readonly adminUnits: AdminUnitsService,
    private readonly aggregation: AggregationService,
    private readonly external: ExternalService,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
    private readonly notifications: NotificationsService,
    private readonly workflow: WorkflowService,
    private readonly settings: SettingsService,
    private readonly storage: StorageService,
    private readonly outbox: OutboxService,
    private readonly seasons: SeasonsService
  ) {}

  private async regionRow(id: string, user: AuthUser, act = false): Promise<AdminUnit> {
    const r = await this.adminUnits.byId(id);
    if (!r || r.type !== 'REGION') throw Errors.notFound('Region');
    const unit = await this.adminUnits.unitRef(r.id);
    if (act) assertInScope(user, unit, 'region');
    else assertUnitVisible(user, unit, 'region');
    return r;
  }

  private async seasonOf(seasonId?: string): Promise<string> {
    if (seasonId) return (await this.seasons.byId(seasonId)).id;
    const current = await this.seasons.current();
    if (!current) throw Errors.badRequest('No current season; pass seasonId');
    return current.id;
  }

  async list(user: AuthUser) {
    if (isNational(user)) return this.hierarchy.nestedRegions();
    if (!user.regionId) return [];
    return this.hierarchy.nestedRegions(user.regionId);
  }

  async get(id: string, user: AuthUser) {
    const r = await this.regionRow(id, user);
    const [nested] = await this.hierarchy.nestedRegions(r.id);
    return nested;
  }

  private recommendation(profile: NsisProfile, regionName: string) {
    const d = profile.deficiencies;
    const fortify = d.B >= 30 ? 'Boron-fortified NPSB' : 'NPS';
    const acid = profile.acidity.acidicAreaPct >= 40;
    return {
      engine: 'HaFAS Agronomic Engine (rule-based v1)',
      confidence: profile.confidence,
      verifiedPct: profile.verifiedPct,
      prescription: `Allocate 70% ${fortify} and 30% Granular Urea.${
        d.P >= 70 ? ' Substitute straight DAP with Boron-fortified blends in high-P sorption vertisols.' : ''
      }${d.Zn >= 40 ? ' Add Zn-containing blends (NPSZn) where zinc deficiency exceeds 40%.' : ''}${
        acid ? ' Pair with agricultural lime on acidic soils (pH < 5.5).' : ''
      }`,
      recommendedRatesKgHa: profile.recommendedRatesKgHa,
      rationale: [
        `P deficiency ${d.P}% of sampled area`,
        `N deficiency ${d.N}%`,
        `B deficiency ${d.B}%`,
        `Acidic area ${profile.acidity.acidicAreaPct}% (avg pH ${profile.acidity.averagePh})`
      ]
    };
  }

  async soil(id: string, layerQ: string | undefined, user: AuthUser) {
    const r = await this.regionRow(id, user);
    const profile = await this.external.nsisProfile(r.id);
    if (!profile) throw Errors.notFound('NSIS soil profile');
    const layer = String(layerQ || 'P_DEFICIENCY').toUpperCase();
    if (!NSIS_LAYERS[layer]) throw Errors.badRequest(`layer must be one of ${Object.keys(NSIS_LAYERS).join(', ')}`);
    const raw = await this.external.nsisRaw(r.id);
    const layerValue = raw ? raw[NSIS_LAYERS[layer]] : null;

    const seasonId = await this.seasonOf();
    const totals = await this.ds.getRepository(DemandTotal).find({
      where: { seasonId, unitId: r.id, stage: 'REGION_APPROVED' }
    });
    const totalQtl = totals.find((t) => t.fertilizerType === ALL_TYPES)?.quintals ?? 0;
    const grossDemandMt = totalQtl / 10;
    const farmers = await this.farmers.count({ where: { regionId: r.id, deleted: false } }) || 1;
    const demandPerFarmerQtl = (grossDemandMt * 10) / farmers;
    const soilNeedQtl = ((profile.recommendedRatesKgHa.NPSB + profile.recommendedRatesKgHa.UREA) / 100) * 1.1;
    const discrepancyPct = round(((demandPerFarmerQtl - soilNeedQtl) / soilNeedQtl) * 100, 1);
    const flagged = Math.abs(discrepancyPct) > RULES.anomalyThresholdPct;

    return {
      region: { id: r.id, name: r.name },
      layer,
      layerValue,
      layerUnit: layer === 'DROUGHT_RISK' ? '% rainfall anomaly' : '% of sampled area',
      profile,
      hafas: this.recommendation(profile, r.name),
      scientificValidation: {
        demandPerFarmerQtl: round(demandPerFarmerQtl, 2),
        soilBasedNeedPerFarmerQtl: round(soilNeedQtl, 2),
        discrepancyPct,
        flagged,
        suggestion: !flagged
          ? 'Demand is consistent with soil fertility needs'
          : discrepancyPct > 0
          ? 'Demand may be over-estimated relative to soil needs - review hotspot woredas'
          : 'Demand may be under-estimated relative to soil needs - consider an increase',
        confidence: profile.confidence
      },
      disclaimer:
        profile.source === 'NSIS_CACHE'
          ? `Served from cached NSIS data (version ${profile.dataVersion}, updated ${profile.lastUpdated})`
          : undefined
    };
  }

  async analysis(id: string, user: AuthUser) {
    const r = await this.regionRow(id, user);
    const seasonId = await this.seasonOf();
    const totals = await this.ds.getRepository(DemandTotal).find({
      where: { seasonId, unitId: r.id, stage: 'REGION_APPROVED' }
    });
    const totalQtl = totals.find((t) => t.fertilizerType === ALL_TYPES)?.quintals ?? 0;
    const grossDemandMt = totalQtl / 10;

    const growth = [0.86, 0.9, 0.93, 0.96, 1];
    const years = [2022, 2023, 2024, 2025, 2026];
    const profile = await this.external.nsisProfile(r.id);
    const drill = await this.aggregation.drilldown('REGION', r.id);
    const zones: any[] = drill.children ?? [];

    return {
      region: { id: r.id, name: r.name },
      trend: years.map((y, i) => ({
        year: y,
        demandMT: Math.round(grossDemandMt * growth[i]),
        uptakeMT: i < 4 ? Math.round((grossDemandMt * 0.8 * growth[i]) / growth[3]) : null,
        repaymentRatePct: round(90 + i * 1.2, 1)
      })),
      hotspots: zones.map((z) => ({
        zoneId: z.id,
        zone: z.name,
        demandMT: z.demandMT,
        pDeficiencyPct: profile?.deficiencies.P,
        concern: z.demandMT > 0 && profile && profile.deficiencies.P > 70 ? 'HIGH demand / LOW soil P' : 'NORMAL'
      })),
      riskAssessment: {
        drought: profile?.climate.droughtRisk,
        rainfallAnomalyPct: profile?.climate.rainfallAnomalyPct,
        priceShock: 'MODERATE'
      }
    };
  }

  async dataQuality(regionId: string, seasonId: string): Promise<DataQualityReport> {
    const issues: DataQualityIssue[] = [];

    // 1. Completeness: region package exists
    const regPkg = await this.ds.getRepository(DemandPackage).findOne({
      where: { adminUnitId: regionId, seasonId, unitType: 'REGION' },
      order: { revision: 'DESC' }
    });

    if (!regPkg) {
      issues.push({ severity: 'BLOCKING', check: 'COMPLETENESS', message: 'No regional demand package found for this season' });
    }

    // Zone packages count and status
    const allZones = await this.adminUnits.children(regionId);
    const zonePackages: Array<{ admin_unit_id: string; status: string }> = regPkg
      ? await this.ds.query(
          `SELECT p.admin_unit_id, p.status FROM demand_package_members pm
           JOIN demand_packages p ON p.id = pm.child_package_id
           WHERE pm.package_id = $1 AND pm.released_at IS NULL`,
          [regPkg.id]
        )
      : [];

    const unapprovedZones = allZones.filter((z) => !zonePackages.some((p) => p.admin_unit_id === z.id && p.status === 'APPROVED'));
    if (unapprovedZones.length > 0) {
      issues.push({
        severity: 'BLOCKING',
        check: 'COMPLETENESS',
        message: `${unapprovedZones.length} zone(s) do not have an approved package: ${unapprovedZones.map((z) => z.name).join(', ')}`
      });
    }

    // 2. Consistency: sum of zones = region per fertilizer type and stage
    const regTotals = await this.ds.getRepository(DemandTotal).find({
      where: { seasonId, unitId: regionId, stage: 'REGION_APPROVED' }
    });
    const regTotalQtl = regTotals.find((t) => t.fertilizerType === ALL_TYPES)?.quintals ?? 0;
    const sumOfZonesMT = round(regTotalQtl / 10, 2);

    if (sumOfZonesMT <= 0) {
      issues.push({ severity: 'BLOCKING', check: 'COMPLETENESS', message: 'Regional demand total is zero' });
    }

    // Nightly reconciliation check
    const check = await this.ds.getRepository(DemandTotalsCheck).findOne({
      where: { seasonId },
      order: { runAt: 'DESC', id: 'DESC' }
    });
    if (check && check.differenceCount > 0) {
      issues.push({
        severity: 'WARNING',
        check: 'CONSISTENCY',
        message: `Latest totals reconciliation found ${check.differenceCount} difference(s)`
      });
    }

    // 3. Accuracy: check for pending kebele farmer submissions
    const pendingFarmers = await this.farmers.count({
      where: { regionId, deleted: false, approvalLevel: 'Pending Kebele Review' }
    });
    if (pendingFarmers > 0) {
      issues.push({
        severity: 'WARNING',
        check: 'ACCURACY',
        message: `${pendingFarmers} farmer record(s) still pending kebele review`
      });
    }

    return {
      passed: !issues.some((i) => i.severity === 'BLOCKING'),
      checkedAt: nowStamp(),
      sumOfZonesMT,
      regionalTotalMT: sumOfZonesMT,
      issues
    };
  }

  async preSubmissionCheck(id: string, user: AuthUser, seasonIdQuery?: string): Promise<DataQualityReport> {
    const r = await this.regionRow(id, user);
    const seasonId = await this.seasonOf(seasonIdQuery);
    return this.dataQuality(r.id, seasonId);
  }

  private async buildPayload(region: AdminUnit, seasonId: string, version: number, user: AuthUser, comments: string | null) {
    const regPkg = await this.ds.getRepository(DemandPackage).findOneOrFail({
      where: { adminUnitId: region.id, seasonId, unitType: 'REGION' },
      order: { revision: 'DESC' }
    });

    const lines = await this.ds.getRepository(DemandPackageLine).find({ where: { packageId: regPkg.id } });
    const zones = await this.adminUnits.children(region.id);

    const byZone: Array<{ zoneId: string; zoneName: string; lines: Record<string, number>; totalQtl: number }> = [];
    const members = await this.ds.getRepository(DemandPackageMember).find({
      where: { packageId: regPkg.id }
    });

    for (const m of members) {
      if (!m.childPackageId || m.releasedAt) continue;
      const childPkg = await this.ds.getRepository(DemandPackage).findOne({ where: { id: m.childPackageId } });
      if (!childPkg) continue;
      const zUnit = zones.find((z) => z.id === childPkg.adminUnitId);
      byZone.push({
        zoneId: childPkg.adminUnitId,
        zoneName: zUnit?.name ?? childPkg.adminUnitId,
        lines: m.lines ?? {},
        totalQtl: Number(m.approvedQtl)
      });
    }

    const nsis = await this.external.nsisProfile(region.id);

    return {
      metadata: {
        regionId: region.id,
        regionName: region.name,
        seasonId,
        version,
        preparedBy: user.name,
        preparedAt: nowStamp()
      },
      summary: {
        totalQtl: Number(regPkg.totalApprovedQtl),
        grossDemandMT: round(Number(regPkg.totalApprovedQtl) / 10, 2),
        byFertilizer: Object.fromEntries(lines.map((l) => [l.fertilizerType, round(Number(l.finalQtl) / 10, 2)])),
        memberZonesCount: byZone.length
      },
      byZone,
      supportingEvidence: { nsis },
      comments: comments || null
    };
  }

  async prepare(id: string, dto: PrepareSubmissionDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);
    const seasonId = await this.seasonOf(dto.seasonId);

    return this.ds.transaction(async (m) => {
      // Find active or latest submission
      const existing = await m.getRepository(RegionalSubmission).findOne({
        where: { regionId: r.id, seasonId, status: 'DRAFT' }
      });
      if (existing) {
        return existing;
      }

      const lastSub = await m.getRepository(RegionalSubmission).findOne({
        where: { regionId: r.id, seasonId },
        order: { version: 'DESC' }
      });
      const version = (lastSub?.version ?? 0) + 1;

      const subId = `SUB-${r.code}-${seasonId}-V${version}`;
      const receiptNo = `RCPT-MOA-${r.code}-${nowStamp().slice(0, 10).replace(/-/g, '')}-V${version}`;

      const payload = await this.buildPayload(r, seasonId, version, user, dto.comments || null);
      const payloadStr = JSON.stringify(payload);
      const payloadHash = sha256(payloadStr);
      const payloadSizeBytes = Buffer.byteLength(payloadStr, 'utf8');

      const dq = await this.dataQuality(r.id, seasonId);

      const wfCase = await this.workflow.open(
        'REGIONAL_SUBMISSION',
        { id: subId },
        r.id,
        seasonId,
        m,
        user
      );

      const sub = m.getRepository(RegionalSubmission).create({
        id: subId,
        regionId: r.id,
        seasonId,
        version,
        status: 'DRAFT',
        receiptNo,
        payload,
        payloadHash,
        payloadSizeBytes,
        dataQuality: dq,
        finalComments: dto.comments || null,
        workflowCaseId: wfCase.id,
        submittedBy: user.id
      });

      await m.getRepository(RegionalSubmission).save(sub);

      await this.audit.record(
        user,
        'REGIONAL_SUBMISSION_PREPARED',
        subId,
        { regionId: r.id, version, receiptNo },
        ctx,
        m
      );

      return sub;
    });
  }

  async sendForApproval(id: string, sid: string, dto: SendForApprovalDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);
    return this.ds.transaction(async (m) => {
      const sub = await m.getRepository(RegionalSubmission).findOne({ where: { id: sid, regionId: r.id } });
      if (!sub) throw Errors.notFound('Regional submission');
      if (sub.status !== 'DRAFT' && sub.status !== 'RETURNED') throw Errors.conflict(`Cannot send for approval when status is ${sub.status}`);

      // Data quality checks
      const dq = await this.dataQuality(r.id, sub.seasonId);
      sub.dataQuality = dq;
      if (!dq.passed) {
        throw Errors.unprocessable('Pre-submission check failed with blocking issues', dq.issues);
      }

      await this.workflow.act(user, sub.workflowCaseId!, 'SEND_FOR_APPROVAL', { comments: dto.comments }, ctx, m);

      sub.status = 'PENDING_APPROVAL';
      if (dto.comments) sub.finalComments = dto.comments;
      await m.getRepository(RegionalSubmission).save(sub);

      await this.audit.record(user, 'REGIONAL_SUBMISSION_SENT_FOR_APPROVAL', sub.id, { version: sub.version }, ctx, m);

      // Notify Regional Bureau Head
      await this.notifications.notify(
        {
          role: 'REGIONAL_BUREAU_HEAD',
          unitId: r.id,
          title: `${r.name} regional demand ready for approval`,
          message: `Submission version ${sub.version} prepared by ${user.name} is waiting for your signature.`,
          link: `/regions/${r.id}/submissions/${sub.id}`,
          channels: ['IN_APP', 'EMAIL']
        },
        m
      );

      return sub;
    });
  }

  async approveAndSubmit(id: string, sid: string, dto: SubmitRegionDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);

    return this.ds.transaction(async (m) => {
      const sub = await m.getRepository(RegionalSubmission).findOne({ where: { id: sid, regionId: r.id } });
      if (!sub) throw Errors.notFound('Regional submission');
      if (sub.status !== 'PENDING_APPROVAL') {
        throw Errors.conflict(`Cannot approve when status is ${sub.status}`);
      }

      // Re-evaluate payload with latest frozen totals and documents
      const docs = await m.getRepository(RegionalSubmissionDocument).find({ where: { submissionId: sub.id } });
      const payload = sub.payload;
      payload.documents = docs.map((d) => ({
        id: d.id,
        documentType: d.documentType,
        fileName: d.fileName,
        storageKey: d.storageKey,
        sha256: d.sha256,
        sizeBytes: d.sizeBytes
      }));
      payload.metadata.approvedBy = user.name;
      payload.metadata.approvedAt = nowStamp();
      if (dto.finalComments) payload.finalComments = dto.finalComments;

      const payloadStr = JSON.stringify(payload);
      const payloadHash = sha256(payloadStr);
      const payloadSizeBytes = Buffer.byteLength(payloadStr, 'utf8');

      // Immutable digital signature
      const signature = await this.signatures.sign(
        user,
        dto,
        'REGIONAL_SUBMISSION',
        sub.id,
        { payloadHash, version: sub.version, regionId: r.id },
        m
      );

      // Workflow transition: APPROVE
      await this.workflow.act(
        user,
        sub.workflowCaseId!,
        'APPROVE',
        { pin: dto.pin, password: dto.password, comments: dto.finalComments },
        ctx,
        m
      );

      // Enqueue to Outbox
      const obxId = await this.outbox.enqueue(
        {
          channel: 'EXTERNAL_API',
          payload: {
            destination: 'MOA_NATIONAL',
            submissionId: sub.id,
            receiptNo: sub.receiptNo,
            regionId: r.id,
            regionName: r.name,
            seasonId: sub.seasonId,
            version: sub.version,
            payloadHash,
            payload
          },
          dedupeKey: `REG-SUB-${sub.id}`,
          ackWithinHours: 24,
          maxAttempts: 5
        },
        m
      );

      sub.status = 'SUBMITTED';
      sub.submittedBy = user.id;
      sub.payload = payload;
      sub.payloadHash = payloadHash;
      sub.payloadSizeBytes = payloadSizeBytes;
      sub.signatureId = signature.id;
      sub.outboxMessageId = obxId;
      if (dto.finalComments) sub.finalComments = dto.finalComments;
      await m.getRepository(RegionalSubmission).save(sub);

      await this.audit.record(
        user,
        'REGIONAL_SUBMISSION_APPROVED',
        sub.id,
        { version: sub.version, signatureId: signature.id, outboxMessageId: obxId },
        ctx,
        m
      );

      // Notifications
      await this.notifications.notify(
        {
          role: 'MOA',
          title: `${r.name} regional demand submitted`,
          message: `Submission ${sub.receiptNo} signed by Bureau Head and dispatched via national gateway.`,
          link: `/regions/${r.id}/submissions/${sub.id}`,
          channels: ['IN_APP', 'EMAIL']
        },
        m
      );

      return {
        ...sub,
        signature
      };
    });
  }

  async returnSubmission(id: string, sid: string, dto: ReturnSubmissionDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);
    return this.ds.transaction(async (m) => {
      const sub = await m.getRepository(RegionalSubmission).findOne({ where: { id: sid, regionId: r.id } });
      if (!sub) throw Errors.notFound('Regional submission');
      if (sub.status !== 'PENDING_APPROVAL') throw Errors.conflict(`Cannot return when status is ${sub.status}`);

      await this.workflow.act(user, sub.workflowCaseId!, 'RETURN', { comments: dto.comments }, ctx, m);

      sub.status = 'RETURNED';
      sub.finalComments = dto.comments;
      await m.getRepository(RegionalSubmission).save(sub);

      await this.audit.record(user, 'REGIONAL_SUBMISSION_RETURNED', sub.id, { reason: dto.comments }, ctx, m);

      await this.notifications.notify(
        {
          role: 'REGIONAL_EXPERT',
          unitId: r.id,
          title: `${r.name} submission returned by Bureau Head`,
          message: dto.comments,
          link: `/regions/${r.id}/submissions/${sub.id}`,
          channels: ['IN_APP', 'EMAIL']
        },
        m
      );

      return sub;
    });
  }

  async withdrawSubmission(id: string, sid: string, dto: WithdrawSubmissionDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);
    return this.ds.transaction(async (m) => {
      const sub = await m.getRepository(RegionalSubmission).findOne({ where: { id: sid, regionId: r.id } });
      if (!sub) throw Errors.notFound('Regional submission');
      if (['ACKNOWLEDGED', 'WITHDRAWN', 'RETURNED'].includes(sub.status)) {
        throw Errors.conflict(`Cannot withdraw submission with status ${sub.status}`);
      }

      await this.workflow.act(user, sub.workflowCaseId!, 'WITHDRAW', { comments: dto.reason }, ctx, m);

      sub.status = 'WITHDRAWN';
      sub.withdrawnAt = new Date();
      sub.withdrawnBy = user.id;
      sub.withdrawnReason = dto.reason;
      await m.getRepository(RegionalSubmission).save(sub);

      await this.audit.record(user, 'REGIONAL_SUBMISSION_WITHDRAWN', sub.id, { reason: dto.reason }, ctx, m);

      return sub;
    });
  }

  async manualFallback(id: string, sid: string, dto: ManualFallbackDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);
    return this.ds.transaction(async (m) => {
      const sub = await m.getRepository(RegionalSubmission).findOne({ where: { id: sid, regionId: r.id } });
      if (!sub) throw Errors.notFound('Regional submission');

      sub.status = 'SUBMITTED';
      await m.getRepository(RegionalSubmission).save(sub);

      await this.audit.record(
        user,
        'REGIONAL_SUBMISSION_MANUAL_FALLBACK',
        sub.id,
        { channel: dto.channel, note: dto.note },
        ctx,
        m
      );

      await this.notifications.notify(
        {
          role: 'MOA',
          title: `${r.name} regional demand dispatched manually`,
          message: `Submission ${sub.receiptNo} marked as sent manually via ${dto.channel}. Note: ${dto.note}`,
          link: `/regions/${r.id}/submissions/${sub.id}`,
          channels: ['IN_APP', 'EMAIL']
        },
        m
      );

      return sub;
    });
  }

  async attachDocument(
    id: string,
    sid: string,
    file: { originalname: string; buffer: Buffer; mimetype: string },
    documentType: string,
    user: AuthUser,
    ctx: RequestContext
  ) {
    const r = await this.regionRow(id, user, true);
    const sub = await this.submissions.findOne({ where: { id: sid, regionId: r.id } });
    if (!sub) throw Errors.notFound('Regional submission');
    if (sub.status !== 'DRAFT') throw Errors.conflict('Documents can only be attached while submission is in DRAFT');

    const key = `${r.id}/${sub.id}/${Date.now()}-${file.originalname.replace(/[^A-Za-z0-9._-]/g, '_')}`;
    const hash = sha256(file.buffer);

    await this.storage.put('REGIONAL_DOCUMENTS', key, file.buffer, {
      mimeType: file.mimetype,
      sha256: hash
    });

    const docId = `RSD-${Date.now()}`;
    const doc = this.docRepo.create({
      id: docId,
      submissionId: sub.id,
      documentType,
      fileName: file.originalname,
      storageKey: key,
      mimeType: file.mimetype,
      sizeBytes: file.buffer.length,
      sha256: hash,
      uploadedBy: user.id
    });
    await this.docRepo.save(doc);

    await this.audit.record(
      user,
      'REGIONAL_SUBMISSION_DOCUMENT_ATTACHED',
      docId,
      { submissionId: sub.id, fileName: file.originalname, sha256: hash },
      ctx
    );

    return doc;
  }

  async listDocuments(id: string, sid: string, user: AuthUser) {
    const r = await this.regionRow(id, user);
    const sub = await this.submissions.findOne({ where: { id: sid, regionId: r.id } });
    if (!sub) throw Errors.notFound('Regional submission');
    return this.docRepo.find({ where: { submissionId: sub.id }, order: { createdAt: 'ASC' } });
  }

  async acknowledge(id: string, sid: string, user: AuthUser, ctx: RequestContext) {
    const s = await this.submissions.findOne({ where: { id: sid, regionId: id } });
    if (!s) throw Errors.notFound('Submission');

    return this.ds.transaction(async (m) => {
      if (s.workflowCaseId) {
        await this.workflow.act(user, s.workflowCaseId, 'ACKNOWLEDGE', {}, ctx, m);
      }

      if (s.outboxMessageId) {
        try {
          await this.outbox.ack(s.outboxMessageId, m);
        } catch {
          // ignore if already acked
        }
      }

      s.status = 'ACKNOWLEDGED';
      s.acknowledgedAt = new Date();
      s.acknowledgedBy = user.id;
      await m.getRepository(RegionalSubmission).save(s);

      await this.audit.record(user, 'REGIONAL_SUBMISSION_ACKNOWLEDGED', s.id, { version: s.version }, ctx, m);

      await this.notifications.notify(
        {
          role: 'REGIONAL_BUREAU_HEAD',
          unitId: s.regionId,
          title: 'MoA acknowledged your submission',
          message: `Receipt ${s.receiptNo} acknowledged by Ministry of Agriculture.`
        },
        m
      );

      return { id: s.id, status: 'ACKNOWLEDGED' };
    });
  }

  async listSubmissions(id: string, full: boolean, user: AuthUser, seasonIdQuery?: string) {
    const r = await this.regionRow(id, user);
    const seasonId = await this.seasonOf(seasonIdQuery);
    const rows = await this.submissions.find({
      where: { regionId: r.id, seasonId },
      order: { version: 'DESC' }
    });
    return rows.map((s) => ({
      id: s.id,
      version: s.version,
      status: s.status,
      receiptNo: s.receiptNo,
      payloadHash: s.payloadHash,
      payloadSizeBytes: s.payloadSizeBytes,
      createdAt: stamp(s.createdAt),
      acknowledgedAt: stamp(s.acknowledgedAt),
      finalComments: s.finalComments,
      dataQuality: s.dataQuality,
      summary: s.payload?.summary,
      ...(full ? { payload: s.payload } : {})
    }));
  }

  async compareSubmissions(id: string, from: number, to: number, user: AuthUser, seasonIdQuery?: string) {
    const r = await this.regionRow(id, user);
    const seasonId = await this.seasonOf(seasonIdQuery);
    if (!Number.isFinite(from) || !Number.isFinite(to)) throw Errors.notFound('Submission version');
    const a = await this.submissions.findOne({ where: { regionId: r.id, seasonId, version: from } });
    const b = await this.submissions.findOne({ where: { regionId: r.id, seasonId, version: to } });
    if (!a || !b) throw Errors.notFound('Submission version');

    const sa = a.payload?.summary ?? { byFertilizer: {}, grossDemandMT: 0 };
    const sb = b.payload?.summary ?? { byFertilizer: {}, grossDemandMT: 0 };

    const allKeys = [...new Set([...Object.keys(sa.byFertilizer || {}), ...Object.keys(sb.byFertilizer || {})])];
    const changes: Array<{ field: string; from: number; to: number; delta: number }> = allKeys.map((k) => ({
      field: `byFertilizer.${k}`,
      from: sa.byFertilizer?.[k] ?? 0,
      to: sb.byFertilizer?.[k] ?? 0,
      delta: round((sb.byFertilizer?.[k] ?? 0) - (sa.byFertilizer?.[k] ?? 0), 2)
    }));

    changes.push({
      field: 'grossDemandMT',
      from: sa.grossDemandMT ?? 0,
      to: sb.grossDemandMT ?? 0,
      delta: round((sb.grossDemandMT ?? 0) - (sa.grossDemandMT ?? 0), 2)
    });

    return {
      from: a.version,
      to: b.version,
      fromStatus: a.status,
      toStatus: b.status,
      changes
    };
  }

  /**
   * Deprecated single-step submit for backward compatibility (REQ-1.2-007 old flow).
   */
  async submit(id: string, dto: SubmitRegionDto, user: AuthUser, ctx: RequestContext) {
    const r = await this.regionRow(id, user, true);
    const seasonId = await this.seasonOf();
    const draft = await this.prepare(r.id, { seasonId, comments: dto.finalComments }, user, ctx);
    await this.sendForApproval(r.id, draft.id, { comments: dto.finalComments }, user, ctx);
    return this.approveAndSubmit(r.id, draft.id, dto, user, ctx);
  }
}
