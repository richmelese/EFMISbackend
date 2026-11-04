import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { DomainEvents } from '../../../common/events';
import { AuthUser, RequestContext } from '../../../common/types/auth-user';
import { roundTo } from '../../../common/utils/decimal';
import { Errors } from '../../../common/utils/errors';
import { nowStamp } from '../../../common/utils/helpers';
import { assertInScope } from '../../../common/utils/scope';
import { AdminUnitsService } from '../../admin-units/admin-units.service';
import { AuditService } from '../../audit/audit.service';
import { DemandSubmission } from '../../demand/entities/demand-submission.entity';
import { DemandReviewedEvent } from '../../demand/events/demand-reviewed.event';
import { NotificationsService } from '../../notifications/notifications.service';
import { Season } from '../../seasons/entities/season.entity';
import { SeasonsService } from '../../seasons/seasons.service';
import { SignaturesService } from '../../signatures/signatures.service';
import { WorkflowService } from '../../workflow/workflow.service';
import { WorkflowAdvanced, WorkflowReminded } from '../../workflow/workflow.types';
import { LEVEL_CONFIG, PACKAGE_REVIEW_WORKFLOWS, REVIEW_LEVEL } from './demand-package-review.workflow';
import {
  AutoSubmitSummaryDto, DemandPackageChildDto, DemandPackageDto, DemandPackageLineDto, DemandPackageMemberDto, DemandPackageSummaryDto
} from './dto/demand-package.dto';
import { DemandPackage, DemandPackageLine, DemandPackageMember, packageId, PackageStatus } from './entities/demand-package.entity';
import { DemandPackageStatusChanged } from './events/demand-package-status-changed.event';

/** What a request contributes to a package: its approved quintals, per fertilizer type. */
export interface MemberSnapshot {
  submissionId: string;
  farmerId: string;
  farmerName: string;
  approvedQtl: number;
  lines: Record<string, number>;
}

/** Approved quintals of a KEBELE_APPROVED request; a line still returned for revision counts for nothing. */
export function snapshotOf(sub: DemandSubmission): MemberSnapshot {
  const lines: Record<string, number> = {};
  for (const l of sub.lines ?? []) {
    if (l.status === 'REVISION_REQUESTED') continue;
    lines[l.fertilizerType] = roundTo((lines[l.fertilizerType] ?? 0) + Number(l.approvedQtl ?? 0), 2);
  }
  const approvedQtl = roundTo(Object.values(lines).reduce((s, q) => s + q, 0), 2);
  return { submissionId: sub.id, farmerId: sub.farmerId, farmerName: sub.farmer?.name ?? sub.farmerId, approvedQtl, lines };
}

/** Package lines: the members' quintals summed per fertilizer type, in type order. */
export function sumLines(members: Pick<MemberSnapshot, 'lines'>[]): DemandPackageLineDto[] {
  const totals = new Map<string, number>();
  for (const m of members) for (const [type, qtl] of Object.entries(m.lines)) totals.set(type, (totals.get(type) ?? 0) + qtl);
  return [...totals.keys()].sort().map(fertilizerType => {
    const approvedQtl = roundTo(totals.get(fertilizerType)!, 2);
    return { fertilizerType, approvedQtl, adjustedQtl: null, finalQtl: approvedQtl };
  });
}

/** Final quintals per fertilizer type of package lines. */
export const finalLines = (lines: Pick<DemandPackageLine, 'fertilizerType' | 'finalQtl'>[]): Record<string, number> =>
  Object.fromEntries(lines.map(l => [l.fertilizerType, Number(l.finalQtl)]));

/** Statuses in which a woreda / zone package is still with its own reviewer (one per unit and season). */
export const ACTIVE_REVIEW_STATUSES: PackageStatus[] = ['OPEN', 'HELD', 'DISPUTED'];

const PACKAGE_WORKFLOWS = new Set(PACKAGE_REVIEW_WORKFLOWS.map(w => w.name));

/** Farmer approval level (registry status, regional submission) once their request's package reaches a level. */
const KEBELE_APPROVED_LEVEL = 'Kebele Approved • Forwarded to Woreda';
const WOREDA_APPROVED_LEVEL = 'Woreda Approved';
const ZONE_APPROVED_LEVEL = 'Zone Approved';

const SYSTEM_ACTOR = { id: null, name: 'System' };

/**
 * Demand packages (Phase 5 Stage A, REQ-1.2-001 / REQ-1.2-003): a kebele's KEBELE_APPROVED requests for a season leave
 * the kebele as one signed package, submitted by the officer or automatically once the season's collection deadline
 * has passed. A package collects members while OPEN; at submission it snapshots them, opens the DEMAND_PACKAGE_REVIEW
 * case at the woreda, joins the woreda's own package (whose members are kebele packages) and notifies the woreda
 * officer. Requests approved later are collected by the next revision (decision P2). Pending, partially approved,
 * returned and rejected requests are never members (decision P1). The same submission path forwards woreda packages to
 * the zone and zone packages to the region (AreaReviewService). A package's status follows its review case.
 */
@Injectable()
export class DemandPackagesService implements OnModuleInit {
  private readonly logger = new Logger(DemandPackagesService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
    private readonly adminUnits: AdminUnitsService,
    private readonly seasons: SeasonsService,
    private readonly signatures: SignaturesService,
    private readonly workflow: WorkflowService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly events: DomainEvents
  ) {}

  onModuleInit() {
    // the kebele's open package exists from the first approval of the season
    this.events.subscribe(DemandReviewedEvent, async (e, m) => {
      if (e.action === 'APPROVE') await this.ensureOpen(e.adminUnitId, e.seasonId, m);
    });
    this.events.subscribe(WorkflowAdvanced, (e, m) => this.followCase(e, m));
    this.events.subscribe(WorkflowReminded, (e, m) => this.remind(e, m));
  }

  /** Daily reminder for a package waiting past its review deadline (woreda: 3 days, zone: 5 days). */
  private async remind(e: WorkflowReminded, m?: EntityManager): Promise<void> {
    if (e.entityType !== 'DEMAND_PACKAGE' || !PACKAGE_WORKFLOWS.has(e.definition)) return;
    await this.inTx(m, async tx => {
      const pkg = await tx.getRepository(DemandPackage).findOneBy({ id: e.entityId });
      if (!pkg?.submittedAt) return;
      const [unit, reviewer] = await Promise.all([this.adminUnits.byId(pkg.adminUnitId, tx), this.adminUnits.byId(e.assigneeUnitId, tx)]);
      const level = REVIEW_LEVEL[reviewer.type];
      if (!level) return;
      const days = Math.floor((Date.now() - new Date(pkg.submittedAt).getTime()) / 86_400_000);
      await this.notifications.notify({
        role: LEVEL_CONFIG[level].role,
        unitId: reviewer.id,
        title: `Reminder: ${unit.name} demand package waiting ${days} day(s)`,
        message: `Revision ${pkg.revision} of the ${unit.name} package (${pkg.totalApprovedQtl} qtl) has been waiting for your review since ${pkg.submittedAt.toISOString().slice(0, 10)}.`,
        link: pkg.parentPackageId ? `/reviews/packages/${pkg.parentPackageId}` : `/reviews/packages/${pkg.id}`,
        channels: ['IN_APP', 'EMAIL']
      }, tx);
    });
  }

  /**
   * Farmers follow their request's package (current season only, like the kebele decision): woreda approval of the
   * kebele package → Woreda Approved; zone approval of the woreda package → Zone Approved; a reopened kebele package
   * goes back to Kebele Approved.
   */
  private async setFarmerLevels(kebelePackageIds: string[], level: string, m: EntityManager): Promise<void> {
    if (!kebelePackageIds.length) return;
    await m.query(
      `UPDATE farmers f SET approval_level = $2
       FROM demand_package_members pm
       JOIN demand_packages p ON p.id = pm.package_id
       JOIN seasons s ON s.id = p.season_id AND s.is_current
       WHERE pm.package_id = ANY($1) AND pm.submission_id IS NOT NULL AND pm.farmer_id = f.id AND NOT f.deleted`,
      [kebelePackageIds, level]
    );
  }

  /**
   * The package status follows its review case. A returned package gives its members back: a kebele's requests go to
   * its next revision, a woreda's kebele packages to the woreda's re-review (AreaReviewService re-attaches them).
   */
  private async followCase(e: WorkflowAdvanced, m?: EntityManager): Promise<void> {
    if (e.entityType !== 'DEMAND_PACKAGE' || !PACKAGE_WORKFLOWS.has(e.definition)) return;
    await this.inTx(m, async tx => {
      const decided = e.toStatus === 'APPROVED' || e.toStatus === 'RETURNED';
      await tx.getRepository(DemandPackage).update({ id: e.entityId }, {
        status: e.toStatus as PackageStatus,
        ...(decided ? { decidedAt: new Date(), decidedBy: e.actorId } : e.toStatus === 'SUBMITTED' ? { decidedAt: null, decidedBy: null } : {})
      });
      const pkg = await tx.getRepository(DemandPackage).findOneByOrFail({ id: e.entityId });
      if (e.toStatus === 'RETURNED') {
        await tx.getRepository(DemandPackageMember).update({ packageId: e.entityId, releasedAt: IsNull() }, { releasedAt: new Date() });
        if (pkg.unitType === 'KEBELE') await this.ensureOpen(pkg.adminUnitId, pkg.seasonId, tx);
      }
      if (pkg.unitType === 'KEBELE' && e.toStatus === 'APPROVED') await this.setFarmerLevels([pkg.id], WOREDA_APPROVED_LEVEL, tx);
      if (pkg.unitType === 'KEBELE' && e.fromStatus === 'APPROVED' && e.toStatus === 'SUBMITTED') await this.setFarmerLevels([pkg.id], KEBELE_APPROVED_LEVEL, tx);
      if (pkg.unitType === 'WOREDA' && e.toStatus === 'APPROVED') {
        const kebelePkgs: Array<{ id: string }> = await tx.query(
          `SELECT k.id FROM demand_package_members wm JOIN demand_packages k ON k.id = wm.child_package_id AND k.status = 'APPROVED'
           WHERE wm.package_id = $1 AND wm.released_at IS NULL`,
          [pkg.id]
        );
        await this.setFarmerLevels(kebelePkgs.map(k => k.id), ZONE_APPROVED_LEVEL, tx);
      }
      await this.events.publish(new DemandPackageStatusChanged(pkg.id, pkg.unitType, pkg.adminUnitId, pkg.seasonId, e.fromStatus, e.toStatus), tx);
    });
  }

  private inTx<T>(m: EntityManager | undefined, fn: (m: EntityManager) => Promise<T>): Promise<T> {
    return m ? fn(m) : this.ds.transaction(fn);
  }

  // ------------------------------------------------------------------ members

  /** KEBELE_APPROVED requests of the kebele and season that are not in a submitted package (a returned one gave them back). */
  async pendingMembers(unitId: string, seasonId: string, m: EntityManager): Promise<MemberSnapshot[]> {
    const subs = await m.getRepository(DemandSubmission).createQueryBuilder('ds')
      .leftJoinAndSelect('ds.lines', 'dl')
      .innerJoinAndSelect('ds.farmer', 'f')
      .where('ds.adminUnitId = :unitId AND ds.seasonId = :seasonId', { unitId, seasonId })
      .andWhere(`ds.status = 'KEBELE_APPROVED'`)
      .andWhere('f.deleted = false')
      .andWhere('NOT EXISTS (SELECT 1 FROM demand_package_members pm WHERE pm.submission_id = ds.id AND pm.released_at IS NULL)')
      .orderBy('ds.id')
      .addOrderBy('dl.fertilizerType')
      .getMany();
    return subs.map(snapshotOf);
  }

  // ------------------------------------------------------------------ open package

  /**
   * The kebele's OPEN package for the season, created (next revision) when there is none. Returns null for a unit that
   * is not a kebele (only kebeles package farmers' requests).
   */
  async ensureOpen(unitId: string, seasonId: string, m?: EntityManager): Promise<DemandPackage | null> {
    return this.inTx(m, async tx => {
      const unit = await this.adminUnits.findById(unitId, tx);
      if (unit?.type !== 'KEBELE') return null;
      const repo = tx.getRepository(DemandPackage);
      const open = await repo.findOne({ where: { adminUnitId: unitId, seasonId, status: 'OPEN' } });
      if (open) return open;
      const revision = await this.nextRevision(unitId, seasonId, tx);
      // a concurrent approval may create the same package: the unique indexes make the second insert a no-op
      await repo.createQueryBuilder().insert().into(DemandPackage)
        .values({ id: packageId(seasonId, unitId, revision), unitType: 'KEBELE', adminUnitId: unitId, seasonId, revision, status: 'OPEN' })
        .orIgnore()
        .execute();
      return repo.findOneOrFail({ where: { adminUnitId: unitId, seasonId, status: 'OPEN' } });
    });
  }

  /**
   * The reviewer's own package for the season — a woreda's (members: kebele packages) or a zone's (members: woreda
   * packages) — while it is still with them (OPEN, HELD or DISPUTED); created (next revision) when there is none.
   */
  async ensureReviewPackage(unitId: string, seasonId: string, unitType: 'WOREDA' | 'ZONE', m: EntityManager): Promise<DemandPackage> {
    const repo = m.getRepository(DemandPackage);
    const active = () => repo.findOne({ where: { adminUnitId: unitId, seasonId, status: In(ACTIVE_REVIEW_STATUSES) } });
    const found = await active();
    if (found) return found;
    const revision = await this.nextRevision(unitId, seasonId, m);
    await repo.createQueryBuilder().insert().into(DemandPackage)
      .values({ id: packageId(seasonId, unitId, revision), unitType, adminUnitId: unitId, seasonId, revision, status: 'OPEN' })
      .orIgnore()
      .execute();
    return (await active())!;
  }

  private async nextRevision(unitId: string, seasonId: string, m: EntityManager): Promise<number> {
    const last = await m.getRepository(DemandPackage).createQueryBuilder('p')
      .select('MAX(p.revision)', 'max')
      .where('p.adminUnitId = :unitId AND p.seasonId = :seasonId', { unitId, seasonId })
      .getRawOne<{ max: number | null }>();
    return (Number(last?.max) || 0) + 1;
  }

  /**
   * The kebele's package for the season as the kebele screen shows it: the OPEN one when there is something to collect
   * or it already exists, otherwise the latest revision. 404 when the kebele has nothing packaged for the season.
   */
  async current(user: AuthUser, query: { seasonId?: string; unitId?: string }): Promise<DemandPackageDto> {
    const unitId = query.unitId || user.kebeleId || user.adminUnitId;
    if (!unitId) throw Errors.badRequest('unitId is required: your account is not assigned to a kebele');
    const unit = await this.adminUnits.byId(unitId);
    assertInScope(user, await this.adminUnits.unitRef(unit), 'admin_unit');
    if (unit.type !== 'KEBELE') throw Errors.badRequest(`${unit.name} is a ${unit.type}; kebele packages belong to kebeles`);
    const season = query.seasonId ? await this.seasons.byId(query.seasonId) : await this.seasons.current();
    if (!season) throw Errors.badRequest('No current season; pass seasonId');

    return this.ds.transaction(async m => {
      const repo = m.getRepository(DemandPackage);
      let pkg = await repo.findOne({ where: { adminUnitId: unit.id, seasonId: season.id, status: 'OPEN' } });
      if (!pkg && (await this.pendingMembers(unit.id, season.id, m)).length) pkg = await this.ensureOpen(unit.id, season.id, m);
      pkg ??= await repo.findOne({ where: { adminUnitId: unit.id, seasonId: season.id }, order: { revision: 'DESC' } });
      if (!pkg) throw Errors.notFound(`${unit.name} has no approved demand to package for ${season.name} yet`);
      return this.toDto(pkg, m);
    });
  }

  // ------------------------------------------------------------------ submission

  /** The kebele officer submits the OPEN package with their PIN (snapshot, signature, review case at the woreda). */
  async submit(user: AuthUser, id: string, credential: { pin?: string; password?: string }, ctx: RequestContext = {}): Promise<DemandPackageDto> {
    return this.ds.transaction(async m => {
      const pkg = await m.getRepository(DemandPackage).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!pkg) throw Errors.notFound('Demand package');
      assertInScope(user, await this.adminUnits.unitRef(pkg.adminUnitId, m), 'demand_package');
      if (pkg.unitType !== 'KEBELE') throw Errors.badRequest('Only kebele packages are submitted here; woreda and zone packages are forwarded by their review');
      if (pkg.status !== 'OPEN') throw Errors.conflict(`Package ${pkg.id} is already ${pkg.status}`, { status: pkg.status });
      const members = await this.pendingMembers(pkg.adminUnitId, pkg.seasonId, m);
      if (!members.length) throw Errors.conflict('The package has no approved requests to submit');
      const lines = sumLines(members);
      const signature = await this.signatures.sign(user, credential, 'DEMAND_PACKAGE', pkg.id, {
        packageId: pkg.id, revision: pkg.revision, submissionIds: members.map(x => x.submissionId), lines
      }, m);
      await this.recordSubmission(pkg, members, lines, { by: user, signatureId: signature.id }, m);
      await this.audit.record(user, 'PACKAGE_SUBMITTED', pkg.id, this.auditDetails(pkg, members, signature.id), { ...ctx, unitId: pkg.adminUnitId }, m);
      return this.toDto(pkg, m);
    });
  }

  /**
   * Decision #5: every kebele request still unpackaged once its season's collection deadline has passed (the deadline
   * day itself still collects) is submitted by the system (no signature). Kebeles with nothing approved are left alone. Run hourly by the scheduler.
   */
  async autoSubmitDue(now = new Date()): Promise<AutoSubmitSummaryDto> {
    const due: Array<{ unitId: string; seasonId: string }> = await this.ds.query(
      `SELECT DISTINCT ds.admin_unit_id AS "unitId", ds.season_id AS "seasonId"
       FROM demand_submissions ds
       JOIN seasons s ON s.id = ds.season_id
       JOIN admin_units u ON u.id = ds.admin_unit_id AND u.type = 'KEBELE'
       JOIN farmers f ON f.id = ds.farmer_id AND NOT f.deleted
       WHERE ds.status = 'KEBELE_APPROVED' AND s.collection_deadline < $1::date
         AND NOT EXISTS (SELECT 1 FROM demand_package_members pm WHERE pm.submission_id = ds.id AND pm.released_at IS NULL)
       ORDER BY 2, 1`,
      [nowStamp(now).slice(0, 10)]
    );
    const packageIds: string[] = [];
    for (const { unitId, seasonId } of due) {
      try {
        const id = await this.ds.transaction(async m => {
          const open = await this.ensureOpen(unitId, seasonId, m);
          const pkg = open && (await m.getRepository(DemandPackage).findOne({ where: { id: open.id }, lock: { mode: 'pessimistic_write' } }));
          if (!pkg || pkg.status !== 'OPEN') return null;
          const members = await this.pendingMembers(unitId, seasonId, m);
          if (!members.length) return null;
          await this.recordSubmission(pkg, members, sumLines(members), { by: null, signatureId: null }, m);
          await this.audit.record(SYSTEM_ACTOR, 'PACKAGE_AUTO_SUBMITTED', pkg.id, this.auditDetails(pkg, members, null), { unitId }, m);
          return pkg.id;
        });
        if (id) packageIds.push(id);
      } catch (err) {
        this.logger.error(`Automatic submission of ${unitId} / ${seasonId} failed: ${(err as Error).message}`);
      }
    }
    return { submitted: packageIds.length, packageIds };
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'demand-package-auto-submit' })
  async autoSubmitTick(): Promise<void> {
    if (!this.config.get<boolean>('schedulerEnabled')) return;
    const summary = await this.autoSubmitDue();
    if (summary.submitted) this.logger.log(`Submitted ${summary.submitted} kebele package(s) at the collection deadline`);
  }

  /** Kebele submission: snapshot the farmers' requests and the lines, then submit to the woreda. */
  private async recordSubmission(
    pkg: DemandPackage,
    members: MemberSnapshot[],
    lines: DemandPackageLineDto[],
    by: { by: AuthUser | null; signatureId: string | null },
    m: EntityManager
  ): Promise<void> {
    await m.getRepository(DemandPackageMember).insert(members.map(x => ({
      packageId: pkg.id, submissionId: x.submissionId, childPackageId: null, farmerId: x.farmerId, approvedQtl: x.approvedQtl, lines: x.lines
    })));
    await m.getRepository(DemandPackageLine).insert(lines.map(l => ({ packageId: pkg.id, ...l })));
    pkg.memberCount = members.length;
    pkg.totalApprovedQtl = roundTo(members.reduce((s, x) => s + x.approvedQtl, 0), 2);
    await this.submitToReviewer(pkg, by, m);
  }

  /**
   * Submit a package (members and lines already recorded) to the unit above: SUBMITTED, review case of that level,
   * membership of the reviewer's own package (woreda / zone level), notification of the reviewer's officers.
   */
  async submitToReviewer(pkg: DemandPackage, by: { by: AuthUser | null; signatureId: string | null }, m: EntityManager): Promise<void> {
    const unit = await this.adminUnits.byId(pkg.adminUnitId, m);
    if (!unit.parentId) throw Errors.conflict(`${unit.name} has no parent unit to submit its package to`);
    const reviewer = await this.adminUnits.byId(unit.parentId, m);
    const level = REVIEW_LEVEL[reviewer.type];
    if (!level) throw Errors.conflict(`${unit.name} cannot submit its package to a ${reviewer.type}`);
    const cfg = LEVEL_CONFIG[level];

    const wfCase = await this.workflow.open(cfg.workflow.name, { id: pkg.id }, reviewer.id, pkg.seasonId, m, by.by ?? undefined);
    let parentPackageId: string | null = null;
    if (cfg.packageType) {
      const parent = await this.ensureReviewPackage(reviewer.id, pkg.seasonId, cfg.packageType, m);
      const lines = await m.getRepository(DemandPackageLine).find({ where: { packageId: pkg.id } });
      await m.getRepository(DemandPackageMember).insert({
        packageId: parent.id, submissionId: null, childPackageId: pkg.id, farmerId: null,
        approvedQtl: roundTo(lines.reduce((s, l) => s + Number(l.finalQtl), 0), 2), lines: finalLines(lines)
      });
      parentPackageId = parent.id;
    }
    Object.assign(pkg, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
      submittedBy: by.by?.id ?? null,
      autoSubmitted: !by.by,
      signatureId: by.signatureId,
      workflowCaseId: wfCase.id,
      parentPackageId,
      decidedAt: null,
      decidedBy: null
    });
    await m.getRepository(DemandPackage).update({ id: pkg.id }, {
      status: pkg.status, memberCount: pkg.memberCount, totalApprovedQtl: pkg.totalApprovedQtl, submittedAt: pkg.submittedAt,
      submittedBy: pkg.submittedBy, autoSubmitted: pkg.autoSubmitted, signatureId: pkg.signatureId, workflowCaseId: pkg.workflowCaseId,
      parentPackageId, decidedAt: null, decidedBy: null
    });

    const how = by.by ? `submitted by ${by.by.name}` : 'submitted automatically at the collection deadline';
    const what = pkg.unitType === 'KEBELE' ? `${pkg.memberCount} farmer request(s)` : `${pkg.memberCount} ${pkg.unitType === 'WOREDA' ? 'kebele' : 'woreda'} package(s)`;
    await this.notifications.notify({
      role: cfg.role,
      unitId: reviewer.id,
      title: `${unit.name} demand package received`,
      message: `${unit.name} ${how}: revision ${pkg.revision}, ${what}, ${pkg.totalApprovedQtl} qtl.`,
      link: level === 'REGION' ? '/regional' : `/reviews/woreda-zone?level=${level.toLowerCase()}`,
      channels: ['IN_APP', 'EMAIL']
    }, m);
  }

  private auditDetails(pkg: DemandPackage, members: MemberSnapshot[], signatureId: string | null) {
    return {
      packageId: pkg.id, seasonId: pkg.seasonId, revision: pkg.revision, memberCount: members.length,
      totalApprovedQtl: pkg.totalApprovedQtl, workflowCaseId: pkg.workflowCaseId, signatureId
    };
  }

  // ------------------------------------------------------------------ views

  async toDto(pkg: DemandPackage, m: EntityManager): Promise<DemandPackageDto> {
    const unit = await this.adminUnits.byId(pkg.adminUnitId, m);
    const season = await m.getRepository(Season).findOneByOrFail({ id: pkg.seasonId });
    let members: DemandPackageMemberDto[] = [];
    let childPackages: DemandPackageChildDto[] = [];
    let lines: DemandPackageLineDto[];
    if (pkg.unitType === 'KEBELE' && pkg.status === 'OPEN') {
      members = await this.pendingMembers(pkg.adminUnitId, pkg.seasonId, m);
      lines = sumLines(members);
    } else if (pkg.unitType === 'KEBELE') {
      members = await this.farmerMembers(pkg.id, m);
      lines = await this.linesOf(pkg.id, m);
    } else {
      childPackages = await this.childPackages(pkg.id, m);
      // while with its reviewer: what it would forward (returned members are replaced by their next revision)
      lines = pkg.status === 'OPEN' || pkg.status === 'HELD' || pkg.status === 'DISPUTED'
        ? sumLines(childPackages.filter(c => c.status !== 'RETURNED'))
        : await this.linesOf(pkg.id, m);
    }
    const revisions = await m.getRepository(DemandPackage).find({
      where: { adminUnitId: pkg.adminUnitId, seasonId: pkg.seasonId }, order: { revision: 'ASC' }
    });
    const live = pkg.unitType === 'KEBELE' && pkg.status === 'OPEN'
      ? { memberCount: members.length, totalApprovedQtl: roundTo(members.reduce((s, x) => s + x.approvedQtl, 0), 2) }
      : pkg.unitType !== 'KEBELE' && ACTIVE_REVIEW_STATUSES.includes(pkg.status)
        ? { memberCount: childPackages.length, totalApprovedQtl: roundTo(lines.reduce((s, l) => s + l.approvedQtl, 0), 2) }
        : { memberCount: pkg.memberCount, totalApprovedQtl: pkg.totalApprovedQtl };
    return {
      ...this.summary(pkg),
      ...live,
      totalFinalQtl: roundTo(lines.reduce((s, l) => s + l.finalQtl, 0), 2),
      unitType: pkg.unitType,
      adminUnitId: pkg.adminUnitId,
      unitName: unit.name,
      seasonId: season.id,
      seasonName: season.name,
      collectionDeadline: season.collectionDeadline,
      submittedBy: pkg.submittedBy,
      signatureId: pkg.signatureId,
      workflowCaseId: pkg.workflowCaseId,
      parentPackageId: pkg.parentPackageId,
      decidedAt: pkg.decidedAt,
      lines,
      members,
      childPackages,
      revisions: revisions.map(r => (r.id === pkg.id ? { ...this.summary(r), ...live } : this.summary(r)))
    };
  }

  async linesOf(packageId: string, m: EntityManager): Promise<DemandPackageLineDto[]> {
    return (await m.getRepository(DemandPackageLine).find({ where: { packageId }, order: { fertilizerType: 'ASC' } }))
      .map(l => ({ fertilizerType: l.fertilizerType, approvedQtl: l.approvedQtl, adjustedQtl: l.adjustedQtl, finalQtl: l.finalQtl }));
  }

  private async farmerMembers(packageId: string, m: EntityManager): Promise<DemandPackageMemberDto[]> {
    const rows: Array<{ submissionId: string; farmerId: string; approvedQtl: string; lines: Record<string, number>; farmerName: string | null }> =
      await m.getRepository(DemandPackageMember).createQueryBuilder('pm')
        .leftJoin('farmers', 'f', 'f.id = pm.farmer_id')
        .select(['pm.submission_id AS "submissionId"', 'pm.farmer_id AS "farmerId"', 'pm.approved_qtl AS "approvedQtl"', 'pm.lines AS lines', 'f.name AS "farmerName"'])
        .where('pm.package_id = :packageId AND pm.submission_id IS NOT NULL', { packageId })
        .orderBy('pm.submission_id')
        .getRawMany();
    return rows.map(r => ({ submissionId: r.submissionId, farmerId: r.farmerId, farmerName: r.farmerName ?? r.farmerId, approvedQtl: Number(r.approvedQtl), lines: r.lines }));
  }

  /** The member packages of a woreda / zone package (kebele / woreda packages) with their current final lines. */
  async childPackages(packageId: string, m: EntityManager): Promise<DemandPackageChildDto[]> {
    const members = await m.getRepository(DemandPackageMember).find({ where: { packageId, submissionId: IsNull() }, order: { id: 'ASC' } });
    if (!members.length) return [];
    const ids = members.map(x => x.childPackageId!);
    const children = await m.getRepository(DemandPackage).find({ where: { id: In(ids) }, relations: ['adminUnit', 'lines'] });
    const byId = new Map(children.map(c => [c.id, c]));
    // a returned revision is replaced by a later revision of the same unit in this package (resubmitted); an approved
    // revision is not: the later one only adds the approvals collected after it was submitted
    const latest = new Map<string, number>();
    for (const c of children) latest.set(c.adminUnitId, Math.max(latest.get(c.adminUnitId) ?? 0, c.revision));
    return members.map(x => {
      const c = byId.get(x.childPackageId!)!;
      const lines = finalLines(c.lines ?? []);
      const newest = latest.get(c.adminUnitId)!;
      return {
        supersededByRevision: c.status === 'RETURNED' && newest > c.revision ? newest : null,
        packageId: c.id, unitType: c.unitType, adminUnitId: c.adminUnitId, unitName: c.adminUnit?.name ?? c.adminUnitId, revision: c.revision,
        status: c.status, approvedQtl: c.totalApprovedQtl, finalQtl: roundTo(Object.values(lines).reduce((s, q) => s + q, 0), 2), lines,
        submittedAt: c.submittedAt, autoSubmitted: c.autoSubmitted, decidedAt: c.decidedAt, released: !!x.releasedAt
      };
    });
  }

  private summary(p: DemandPackage): DemandPackageSummaryDto {
    return {
      id: p.id, revision: p.revision, status: p.status, memberCount: p.memberCount, totalApprovedQtl: p.totalApprovedQtl,
      submittedAt: p.submittedAt, autoSubmitted: p.autoSubmitted
    };
  }
}
