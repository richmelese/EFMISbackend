import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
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
import { DEMAND_PACKAGE_REVIEW_WORKFLOW } from './demand-package-review.workflow';
import { AutoSubmitSummaryDto, DemandPackageDto, DemandPackageLineDto, DemandPackageMemberDto, DemandPackageSummaryDto } from './dto/demand-package.dto';
import { DemandPackage, DemandPackageLine, DemandPackageMember, packageId } from './entities/demand-package.entity';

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

/** Notification role for the unit a package is submitted to. */
const REVIEWER_ROLE: Record<string, string> = { WOREDA: 'WOREDA', SPECIAL_WOREDA: 'WOREDA', ZONE: 'ZONE', CITY_ADMIN: 'ZONE' };

const SYSTEM_ACTOR = { id: null, name: 'System' };

/**
 * Demand packages (Phase 5 Stage A, REQ-1.2-001 / REQ-1.2-003): a kebele's KEBELE_APPROVED requests for a season leave
 * the kebele as one signed package, submitted by the officer or automatically once the season's collection deadline
 * has passed. A package collects members while OPEN; at submission it snapshots them, opens the DEMAND_PACKAGE_REVIEW
 * case at the woreda and notifies the woreda officer. Requests approved later are collected by the next revision
 * (decision P2). Pending, partially approved, returned and rejected requests are never members (decision P1).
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
  }

  private inTx<T>(m: EntityManager | undefined, fn: (m: EntityManager) => Promise<T>): Promise<T> {
    return m ? fn(m) : this.ds.transaction(fn);
  }

  // ------------------------------------------------------------------ members

  /** KEBELE_APPROVED requests of the kebele and season that are not yet in a submitted package. */
  async pendingMembers(unitId: string, seasonId: string, m: EntityManager): Promise<MemberSnapshot[]> {
    const subs = await m.getRepository(DemandSubmission).createQueryBuilder('ds')
      .leftJoinAndSelect('ds.lines', 'dl')
      .innerJoinAndSelect('ds.farmer', 'f')
      .where('ds.adminUnitId = :unitId AND ds.seasonId = :seasonId', { unitId, seasonId })
      .andWhere(`ds.status = 'KEBELE_APPROVED'`)
      .andWhere('f.deleted = false')
      .andWhere('NOT EXISTS (SELECT 1 FROM demand_package_members pm WHERE pm.submission_id = ds.id)')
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
      const last = await repo.createQueryBuilder('p')
        .select('MAX(p.revision)', 'max')
        .where('p.adminUnitId = :unitId AND p.seasonId = :seasonId', { unitId, seasonId })
        .getRawOne<{ max: number | null }>();
      const revision = (Number(last?.max) || 0) + 1;
      // a concurrent approval may create the same package: the unique indexes make the second insert a no-op
      await repo.createQueryBuilder().insert().into(DemandPackage)
        .values({ id: packageId(seasonId, unitId, revision), unitType: 'KEBELE', adminUnitId: unitId, seasonId, revision, status: 'OPEN' })
        .orIgnore()
        .execute();
      return repo.findOneOrFail({ where: { adminUnitId: unitId, seasonId, status: 'OPEN' } });
    });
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
  async submit(user: AuthUser, id: string, pin: string, ctx: RequestContext = {}): Promise<DemandPackageDto> {
    return this.ds.transaction(async m => {
      const pkg = await m.getRepository(DemandPackage).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!pkg) throw Errors.notFound('Demand package');
      assertInScope(user, await this.adminUnits.unitRef(pkg.adminUnitId, m), 'demand_package');
      if (pkg.unitType !== 'KEBELE') throw Errors.badRequest('Only kebele packages are submitted here; woreda and zone packages are forwarded by their review');
      if (pkg.status !== 'OPEN') throw Errors.conflict(`Package ${pkg.id} is already ${pkg.status}`, { status: pkg.status });
      const members = await this.pendingMembers(pkg.adminUnitId, pkg.seasonId, m);
      if (!members.length) throw Errors.conflict('The package has no approved requests to submit');
      const lines = sumLines(members);
      const signature = await this.signatures.sign(user, { pin }, 'DEMAND_PACKAGE', pkg.id, {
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
         AND NOT EXISTS (SELECT 1 FROM demand_package_members pm WHERE pm.submission_id = ds.id)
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

  /** Snapshot members and lines, mark SUBMITTED, open the review case one level up and tell its officers. */
  private async recordSubmission(
    pkg: DemandPackage,
    members: MemberSnapshot[],
    lines: DemandPackageLineDto[],
    by: { by: AuthUser | null; signatureId: string | null },
    m: EntityManager
  ): Promise<void> {
    const unit = await this.adminUnits.byId(pkg.adminUnitId, m);
    if (!unit.parentId) throw Errors.conflict(`${unit.name} has no parent unit to submit its package to`);
    const reviewer = await this.adminUnits.byId(unit.parentId, m);

    await m.getRepository(DemandPackageMember).insert(members.map(x => ({
      packageId: pkg.id, submissionId: x.submissionId, childPackageId: null, farmerId: x.farmerId, approvedQtl: x.approvedQtl, lines: x.lines
    })));
    await m.getRepository(DemandPackageLine).insert(lines.map(l => ({ packageId: pkg.id, ...l })));

    const wfCase = await this.workflow.open(DEMAND_PACKAGE_REVIEW_WORKFLOW.name, { id: pkg.id }, reviewer.id, pkg.seasonId, m, by.by ?? undefined);
    Object.assign(pkg, {
      status: 'SUBMITTED',
      memberCount: members.length,
      totalApprovedQtl: roundTo(members.reduce((s, x) => s + x.approvedQtl, 0), 2),
      submittedAt: new Date(),
      submittedBy: by.by?.id ?? null,
      autoSubmitted: !by.by,
      signatureId: by.signatureId,
      workflowCaseId: wfCase.id
    });
    await m.getRepository(DemandPackage).update({ id: pkg.id }, {
      status: pkg.status, memberCount: pkg.memberCount, totalApprovedQtl: pkg.totalApprovedQtl, submittedAt: pkg.submittedAt,
      submittedBy: pkg.submittedBy, autoSubmitted: pkg.autoSubmitted, signatureId: pkg.signatureId, workflowCaseId: pkg.workflowCaseId
    });

    const how = by.by ? `submitted by ${by.by.name}` : 'submitted automatically at the collection deadline';
    await this.notifications.notify({
      role: REVIEWER_ROLE[reviewer.type] ?? reviewer.type,
      unitId: reviewer.id,
      title: `${unit.name} demand package received`,
      message: `${unit.name} ${how}: revision ${pkg.revision}, ${pkg.memberCount} farmer request(s), ${pkg.totalApprovedQtl} qtl approved.`,
      link: '/reviews/woreda',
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

  private async toDto(pkg: DemandPackage, m: EntityManager): Promise<DemandPackageDto> {
    const unit = await this.adminUnits.byId(pkg.adminUnitId, m);
    const season = await m.getRepository(Season).findOneByOrFail({ id: pkg.seasonId });
    let members: DemandPackageMemberDto[];
    let lines: DemandPackageLineDto[];
    if (pkg.status === 'OPEN') {
      members = await this.pendingMembers(pkg.adminUnitId, pkg.seasonId, m);
      lines = sumLines(members);
    } else {
      const rows: Array<DemandPackageMember & { farmerName: string | null }> = await m.getRepository(DemandPackageMember).createQueryBuilder('pm')
        .leftJoin('farmers', 'f', 'f.id = pm.farmer_id')
        .select(['pm.submission_id AS "submissionId"', 'pm.farmer_id AS "farmerId"', 'pm.approved_qtl AS "approvedQtl"', 'pm.lines AS lines', 'f.name AS "farmerName"'])
        .where('pm.package_id = :id', { id: pkg.id })
        .orderBy('pm.submission_id')
        .getRawMany();
      members = rows.map(r => ({
        submissionId: r.submissionId!, farmerId: r.farmerId!, farmerName: r.farmerName ?? r.farmerId!, approvedQtl: Number(r.approvedQtl), lines: r.lines
      }));
      lines = (await m.getRepository(DemandPackageLine).find({ where: { packageId: pkg.id }, order: { fertilizerType: 'ASC' } }))
        .map(l => ({ fertilizerType: l.fertilizerType, approvedQtl: l.approvedQtl, adjustedQtl: l.adjustedQtl, finalQtl: l.finalQtl }));
    }
    const revisions = await m.getRepository(DemandPackage).find({
      where: { adminUnitId: pkg.adminUnitId, seasonId: pkg.seasonId }, order: { revision: 'ASC' }
    });
    const live = pkg.status === 'OPEN'
      ? { memberCount: members.length, totalApprovedQtl: roundTo(members.reduce((s, x) => s + x.approvedQtl, 0), 2) }
      : { memberCount: pkg.memberCount, totalApprovedQtl: pkg.totalApprovedQtl };
    return {
      ...this.summary(pkg),
      ...live,
      unitType: pkg.unitType,
      adminUnitId: pkg.adminUnitId,
      unitName: unit.name,
      seasonId: season.id,
      seasonName: season.name,
      collectionDeadline: season.collectionDeadline,
      submittedBy: pkg.submittedBy,
      signatureId: pkg.signatureId,
      workflowCaseId: pkg.workflowCaseId,
      lines,
      members,
      revisions: revisions.map(r => (r.id === pkg.id ? { ...this.summary(r), ...live } : this.summary(r)))
    };
  }

  private summary(p: DemandPackage): DemandPackageSummaryDto {
    return {
      id: p.id, revision: p.revision, status: p.status, memberCount: p.memberCount, totalApprovedQtl: p.totalApprovedQtl,
      submittedAt: p.submittedAt, autoSubmitted: p.autoSubmitted
    };
  }
}
