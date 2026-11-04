import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { can } from '../../../common/constants/permissions';
import { AuthUser, RequestContext } from '../../../common/types/auth-user';
import { roundTo } from '../../../common/utils/decimal';
import { nowStamp } from '../../../common/utils/helpers';
import { exportRowCount, renderTableExport, TABLE_EXPORT_TYPES, type ExportDocument, type TableExportFormat } from '../../../common/utils/table-export';
import { DEMAND_DEFINITIONS } from '../../aggregation/drilldown.service';
import { Errors } from '../../../common/utils/errors';
import { assertInScope, inScope, scopeCondition } from '../../../common/utils/scope';
import { AdminUnitsService } from '../../admin-units/admin-units.service';
import { AlertsService } from '../../alerts/alerts.service';
import { AuditService } from '../../audit/audit.service';
import { CommentsService } from '../../comments/comments.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { SeasonsService } from '../../seasons/seasons.service';
import { SignaturesService } from '../../signatures/signatures.service';
import { WorkflowService } from '../../workflow/workflow.service';
import { LEVEL_CONFIG } from './demand-package-review.workflow';
import { DemandPackagesService, finalLines, sumLines } from './demand-packages.service';
import {
  CreatePackageAdjustmentDto, CreatePackageCommentDto, PackageAdjustmentDto, PackageCommentDto, PackageDecision, PackageDecisionDto,
  PackageDecisionResultDto, PackageDetailDto, PackageMetricsDto, PackageQueueItemDto, PackageVersionDto
} from './dto/area-review.dto';
import { DemandPackageChildDto } from './dto/demand-package.dto';
import {
  DemandPackage, DemandPackageAdjustment, DemandPackageLine, DemandPackageMember, DemandPackageVersion, PackageStatus
} from './entities/demand-package.entity';

/** Comment thread scope of a package (CommentsService). */
export const PACKAGE_THREAD = 'DEMAND_PACKAGE';

/** Queue level → the packages it reviews. */
const QUEUE_CHILD_TYPE = { woreda: 'KEBELE', zone: 'WOREDA' } as const;
/** Officers told about a decision on their package. */
const OWNER_ROLE: Record<string, string> = { KEBELE: 'KEBELE', WOREDA: 'WOREDA', ZONE: 'ZONE' };
/** An adjustment above this share of the quantity is flagged on the dashboard. */
const LARGE_ADJUSTMENT_PCT = 10;
const WAITING: PackageStatus[] = ['SUBMITTED', 'HELD', 'DISPUTED'];

const isLarge = (a: Pick<DemandPackageAdjustment, 'changePct' | 'toQtl'>) =>
  a.changePct === null ? Number(a.toQtl) > 0 : Math.abs(Number(a.changePct)) > LARGE_ADJUSTMENT_PCT;

/**
 * Woreda and zone review of demand packages (Phase 5 Stage B, REQ-1.2-003 / REQ-1.2-004). The woreda reviews its own
 * package, whose members are the kebele packages submitted to it; the zone reviews its package of woreda packages.
 *  - APPROVE / RETURN the waiting members, PARTIAL_APPROVE (some approved and locked, the others returned),
 *    HOLD (woreda) / DISPUTE (zone, flags the discrepancy for the region) and RESUME. Each member decision is an
 *    action on the member's review case (signature where the step requires it).
 *  - A returned member comes back as a new revision: a kebele resubmits its requests, a woreda package returned by the
 *    zone reopens its kebele packages in the woreda's next package.
 *  - Once every member is approved (decision P3) the reviewer's package is signed and submitted to the next level.
 *  - Adjustments change a waiting member's quantity of one fertilizer type, with a mandatory justification; every
 *    change is versioned and audited.
 */
/**
 * The queue and its counts leave out a revision returned for revision once the unit has submitted a later one; it stays
 * in the package's revision history. A newer revision still being prepared (OPEN) does not hide it, so the reviewer
 * still sees the unit as returned until it resubmits. An approved revision always stays: a later revision only adds
 * the approvals collected after it was submitted.
 */
const NOT_SUPERSEDED = `NOT (p.status = 'RETURNED' AND EXISTS (SELECT 1 FROM demand_packages nx WHERE nx.admin_unit_id = p.admin_unit_id
  AND nx.season_id = p.season_id AND nx.revision > p.revision AND nx.status <> 'OPEN'))`;

@Injectable()
export class AreaReviewService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly adminUnits: AdminUnitsService,
    private readonly seasons: SeasonsService,
    private readonly packages: DemandPackagesService,
    private readonly workflow: WorkflowService,
    private readonly signatures: SignaturesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly alerts: AlertsService,
    private readonly comments: CommentsService
  ) {}

  // ------------------------------------------------------------------ reading

  async queue(user: AuthUser, query: { level: 'woreda' | 'zone'; seasonId?: string; status?: string }): Promise<PackageQueueItemDto[]> {
    const seasonId = await this.seasonOf(query.seasonId);
    const qb = this.ds.getRepository(DemandPackage).createQueryBuilder('p')
      .innerJoinAndSelect('p.adminUnit', 'u')
      .leftJoinAndSelect('p.lines', 'l')
      .where('p.unitType = :type AND p.seasonId = :seasonId', { type: QUEUE_CHILD_TYPE[query.level], seasonId })
      .andWhere(`p.status <> 'OPEN'`)
      .andWhere(NOT_SUPERSEDED);
    if (query.status) qb.andWhere('p.status = :status', { status: query.status });
    const scope = scopeCondition(user, 'p', 'adminUnitId');
    qb.andWhere(scope.sql, scope.params).orderBy('p.submittedAt', 'DESC').addOrderBy('p.id', 'ASC');
    const now = Date.now();
    return (await qb.getMany()).map(p => ({
      id: p.id, unitType: p.unitType, adminUnitId: p.adminUnitId, unitName: p.adminUnit?.name ?? p.adminUnitId, revision: p.revision, status: p.status,
      submittedAt: p.submittedAt, autoSubmitted: p.autoSubmitted, decidedAt: p.decidedAt, memberCount: p.memberCount, totalApprovedQtl: p.totalApprovedQtl,
      totalFinalQtl: roundTo((p.lines ?? []).reduce((s, l) => s + Number(l.finalQtl), 0), 2), parentPackageId: p.parentPackageId,
      pendingHours: WAITING.includes(p.status) && p.submittedAt ? roundTo((now - new Date(p.submittedAt).getTime()) / 3_600_000, 1) : null
    }));
  }

  async detail(user: AuthUser, id: string): Promise<PackageDetailDto> {
    return this.ds.transaction(async m => {
      const pkg = await this.load(user, id, m);
      return this.detailOf(user, pkg, m);
    });
  }

  async metrics(user: AuthUser, query: { level: 'woreda' | 'zone'; seasonId?: string }): Promise<PackageMetricsDto> {
    const seasonId = await this.seasonOf(query.seasonId);
    const type = QUEUE_CHILD_TYPE[query.level];
    const scope = scopeCondition(user, 'p', 'adminUnitId');
    const rows: Array<{ unitId: string; unitName: string; status: string; hours: string | null }> = await this.ds.getRepository(DemandPackage)
      .createQueryBuilder('p')
      .innerJoin('p.adminUnit', 'u')
      .select(['p.adminUnitId AS "unitId"', 'u.name AS "unitName"', 'p.status AS status'])
      .addSelect(`CASE WHEN p.status = 'APPROVED' THEN EXTRACT(EPOCH FROM (p.decidedAt - p.submittedAt)) / 3600 END`, 'hours')
      .where('p.unitType = :type AND p.seasonId = :seasonId', { type, seasonId })
      .andWhere(`p.status <> 'OPEN'`)
      .andWhere(NOT_SUPERSEDED)
      .andWhere(scope.sql, scope.params)
      .getRawMany();

    const statusCounts: Record<string, number> = { SUBMITTED: 0, APPROVED: 0, RETURNED: 0, HELD: 0, DISPUTED: 0 };
    const units = new Map<string, { unitId: string; unitName: string; submitted: number; approved: number; hours: number[] }>();
    for (const r of rows) {
      statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
      const u = units.get(r.unitId) ?? { unitId: r.unitId, unitName: r.unitName, submitted: 0, approved: 0, hours: [] };
      u.submitted++;
      if (r.status === 'APPROVED') {
        u.approved++;
        if (r.hours !== null) u.hours.push(Number(r.hours));
      }
      units.set(r.unitId, u);
    }
    const avg = (h: number[]) => (h.length ? roundTo(h.reduce((s, x) => s + x, 0) / h.length, 1) : null);

    const adjustments = await this.ds.getRepository(DemandPackageAdjustment).createQueryBuilder('a')
      .innerJoin(DemandPackage, 'p', 'p.id = a.memberPackageId')
      .where('p.unitType = :type AND p.seasonId = :seasonId', { type, seasonId })
      .andWhere(scope.sql, scope.params)
      .orderBy('a.id', 'DESC')
      .getMany();
    const large = adjustments.filter(isLarge);
    return {
      level: query.level,
      seasonId,
      pendingCount: statusCounts.SUBMITTED,
      statusCounts,
      avgApprovalHours: avg([...units.values()].flatMap(u => u.hours)),
      byUnit: [...units.values()].sort((a, b) => a.unitName.localeCompare(b.unitName))
        .map(u => ({ unitId: u.unitId, unitName: u.unitName, submitted: u.submitted, approved: u.approved, avgApprovalHours: avg(u.hours) })),
      adjustmentCount: adjustments.length,
      largeAdjustmentCount: large.length,
      largeAdjustments: await this.adjustmentDtos(large.slice(0, 20), this.ds.manager)
    };
  }

  // ------------------------------------------------------------------ decisions

  async decide(user: AuthUser, id: string, dto: PackageDecisionDto, ctx: RequestContext = {}): Promise<PackageDecisionResultDto> {
    return this.ds.transaction(async m => {
      const pkg = await this.loadReviewPackage(user, id, m, true);
      const level = pkg.unitType as 'WOREDA' | 'ZONE';
      const action = dto.action;
      if (action === 'HOLD' && level !== 'WOREDA') throw Errors.badRequest('Only a woreda holds a package; the zone disputes it');
      if (action === 'DISPUTE' && level !== 'ZONE') throw Errors.badRequest('Only a zone disputes a package; the woreda holds it');
      const paused: PackageStatus = level === 'WOREDA' ? 'HELD' : 'DISPUTED';
      // RESUME continues a held package, or held members of an open one (a kebele held on its own)
      if (action === 'RESUME' ? pkg.status !== paused && pkg.status !== 'OPEN' : pkg.status !== 'OPEN') {
        throw Errors.conflict(`${action} is not available while the package is ${pkg.status}`, { status: pkg.status });
      }
      const comments = dto.comments?.trim() || null;
      if (['RETURN', 'PARTIAL_APPROVE', 'HOLD', 'DISPUTE'].includes(action) && !comments) throw Errors.badRequest(`Comments are required for ${action}`);
      if ((action === 'APPROVE' || action === 'PARTIAL_APPROVE') && !dto.pin && !dto.password) {
        throw Errors.badRequest('Approval requires an electronic signature: PIN (or account password)');
      }
      const credential = { pin: dto.pin, password: dto.password };

      const members = (await this.packages.childPackages(pkg.id, m)).filter(c => !c.released);
      const plan = this.planDecision(action, dto, members, paused);
      const children = await m.getRepository(DemandPackage).find({ where: { id: In(plan.map(p => p.packageId)) } });
      const byId = new Map(children.map(c => [c.id, c]));

      for (const step of plan) {
        const child = byId.get(step.packageId)!;
        if (!child.workflowCaseId) throw Errors.conflict(`${child.id} has no review case`);
        await this.workflow.act(user, child.workflowCaseId, step.action, { ...credential, comments: step.comments }, ctx, m);
        if (step.action === 'RETURN' && child.unitType === 'WOREDA') await this.reopenForWoreda(user, child, step.comments!, m);
        await this.tellOwner(child, step.action, step.comments, pkg, m);
      }

      // holding chosen members (memberIds) pauses only them: the package stays open for the other members
      const wholePackage = action === 'DISPUTE' || action === 'RESUME' || (action === 'HOLD' && !dto.memberIds?.length);
      if (wholePackage && pkg.status !== (action === 'RESUME' ? 'OPEN' : paused)) {
        pkg.status = action === 'RESUME' ? 'OPEN' : paused;
        await m.getRepository(DemandPackage).update({ id: pkg.id }, { status: pkg.status });
      }
      if (action === 'DISPUTE') await this.flagDispute(pkg, comments!, m);

      await this.audit.record(user, `PACKAGE_${action}`, pkg.id, {
        packageId: pkg.id, level, comments, members: plan.map(p => ({ packageId: p.packageId, action: p.action }))
      }, { ...ctx, unitId: pkg.adminUnitId }, m);

      const forwarded = action === 'APPROVE' || action === 'PARTIAL_APPROVE' ? await this.forwardIfComplete(user, pkg, credential, ctx, m) : false;
      return { forwarded, package: await this.detailOf(user, pkg, m) };
    });
  }

  /** Which member cases get which action. Every member named must be waiting for this review. */
  private planDecision(action: PackageDecision, dto: PackageDecisionDto, members: DemandPackageChildDto[], paused: PackageStatus) {
    const waiting = members.filter(c => c.status === 'SUBMITTED');
    const comments = dto.comments?.trim() || null;
    if (action === 'RESUME') {
      const held = members.filter(c => c.status === paused);
      const ids = dto.memberIds ?? held.map(c => c.packageId);
      const stray = ids.find(i => !held.some(h => h.packageId === i));
      if (stray) throw Errors.badRequest(`${stray} is not on hold`);
      if (!ids.length) throw Errors.conflict('Nothing in this package is on hold');
      return [...new Set(ids)].map(packageId => ({ packageId, action: 'RESUME', comments }));
    }

    if (action === 'PARTIAL_APPROVE') {
      const decisions = dto.members ?? [];
      const named = new Set(decisions.map(d => d.packageId));
      const stray = decisions.find(d => !waiting.some(w => w.packageId === d.packageId));
      if (stray) throw Errors.badRequest(`${stray.packageId} is not waiting for this review`);
      if (named.size !== decisions.length) throw Errors.badRequest('Each member can be decided once');
      if (waiting.some(w => !named.has(w.packageId))) throw Errors.badRequest('Partial approval needs a decision (APPROVE or RETURN) for every waiting member');
      if (!decisions.some(d => d.decision === 'APPROVE') || !decisions.some(d => d.decision === 'RETURN')) {
        throw Errors.badRequest('Partial approval approves some members and returns the others; use Approve or Return otherwise');
      }
      return decisions.map(d => ({ packageId: d.packageId, action: d.decision, comments: d.decision === 'RETURN' ? d.comments?.trim() || comments : comments }));
    }

    const ids = dto.memberIds ?? waiting.map(w => w.packageId);
    const stray = ids.find(i => !waiting.some(w => w.packageId === i));
    if (stray) throw Errors.badRequest(`${stray} is not waiting for this review`);
    if (!ids.length) throw Errors.conflict('Nothing in this package is waiting for your review');
    return [...new Set(ids)].map(packageId => ({ packageId, action, comments }));
  }

  /**
   * Decision P3: the reviewer's package goes to the next level once every member is approved — a returned member only
   * counts once a later revision of the same unit is in the package (and approved). Signed with the approver's PIN.
   */
  private async forwardIfComplete(
    user: AuthUser, pkg: DemandPackage, credential: { pin?: string; password?: string }, ctx: RequestContext, m: EntityManager
  ): Promise<boolean> {
    const members = (await this.packages.childPackages(pkg.id, m)).filter(c => !c.released);
    if (members.some(c => WAITING.includes(c.status as PackageStatus))) return false;
    const unresolved = members.filter(c => c.status === 'RETURNED' && !members.some(o => o.adminUnitId === c.adminUnitId && o.revision > c.revision));
    if (unresolved.length) return false;
    const approved = members.filter(c => c.status === 'APPROVED');
    if (!approved.length) return false;

    const lines = sumLines(approved);
    await m.getRepository(DemandPackageLine).delete({ packageId: pkg.id });
    await m.getRepository(DemandPackageLine).insert(lines.map(l => ({ packageId: pkg.id, ...l })));
    for (const c of approved) {
      await m.getRepository(DemandPackageMember).update({ packageId: pkg.id, childPackageId: c.packageId, releasedAt: IsNull() }, { approvedQtl: c.finalQtl, lines: c.lines });
    }
    pkg.memberCount = approved.length;
    pkg.totalApprovedQtl = roundTo(approved.reduce((s, c) => s + c.finalQtl, 0), 2);
    const signature = await this.signatures.sign(user, credential, 'DEMAND_PACKAGE', pkg.id, {
      packageId: pkg.id, revision: pkg.revision, memberPackageIds: approved.map(c => c.packageId), lines
    }, m);
    await this.packages.submitToReviewer(pkg, { by: user, signatureId: signature.id }, m);
    await this.audit.record(user, 'PACKAGE_FORWARDED', pkg.id, {
      packageId: pkg.id, revision: pkg.revision, memberCount: pkg.memberCount, totalQtl: pkg.totalApprovedQtl,
      signatureId: signature.id, workflowCaseId: pkg.workflowCaseId, parentPackageId: pkg.parentPackageId
    }, { ...ctx, unitId: pkg.adminUnitId }, m);
    return true;
  }

  /** The zone returned a woreda package: its kebele packages are reviewed again in the woreda's next package. */
  private async reopenForWoreda(user: AuthUser, woredaPkg: DemandPackage, comments: string, m: EntityManager): Promise<void> {
    const next = await this.packages.ensureReviewPackage(woredaPkg.adminUnitId, woredaPkg.seasonId, 'WOREDA', m);
    const kebelePkgs = (await this.packages.childPackages(woredaPkg.id, m)).filter(c => c.status === 'APPROVED');
    for (const k of kebelePkgs) {
      const child = await m.getRepository(DemandPackage).findOneByOrFail({ id: k.packageId });
      await m.getRepository(DemandPackageMember).insert({
        packageId: next.id, submissionId: null, childPackageId: child.id, farmerId: null, approvedQtl: k.finalQtl, lines: k.lines
      });
      await m.getRepository(DemandPackage).update({ id: child.id }, { parentPackageId: next.id });
      await this.workflow.act(user, child.workflowCaseId!, 'REOPEN', { comments }, {}, m);
    }
  }

  private async flagDispute(pkg: DemandPackage, comments: string, m: EntityManager): Promise<void> {
    const unit = await this.adminUnits.byId(pkg.adminUnitId, m);
    if (!unit.parentId) return;
    await this.notifications.notify({
      role: 'REGION', unitId: unit.parentId, title: `${unit.name}: demand package disputed`, message: comments, link: `/reviews/packages/${pkg.id}`, channels: ['IN_APP', 'EMAIL']
    }, m);
    await this.alerts.raise({
      severity: 'MEDIUM_YELLOW', title: `Demand dispute flagged in ${unit.name}`, category: 'Demand Anomaly', trigger: comments,
      affectedArea: unit.name, actionRequired: 'Regional review of the disputed figures', sourceType: 'ZONE', sourceId: unit.id,
      unitId: unit.id, dedupeKey: `PKG-DISPUTE-${pkg.id}`
    }, m);
  }

  private async tellOwner(child: DemandPackage, action: string, comments: string | null, reviewPkg: DemandPackage, m: EntityManager): Promise<void> {
    const verb: Record<string, string> = { APPROVE: 'approved', RETURN: 'returned for revision', HOLD: 'put on hold', RESUME: 'back in review', DISPUTE: 'disputed' };
    const reviewer = await this.adminUnits.byId(reviewPkg.adminUnitId, m);
    await this.notifications.notify({
      role: OWNER_ROLE[child.unitType] ?? child.unitType,
      unitId: child.adminUnitId,
      title: `Demand package revision ${child.revision} ${verb[action] ?? action.toLowerCase()} by ${reviewer.name}`,
      message: comments ?? `${child.id} ${verb[action] ?? action.toLowerCase()}.`,
      link: child.unitType === 'KEBELE' ? '/reviews/kebele' : `/reviews/packages/${child.id}`,
      channels: action === 'RETURN' ? ['IN_APP', 'EMAIL'] : ['IN_APP']
    }, m);
  }

  // ------------------------------------------------------------------ adjustments

  async adjust(user: AuthUser, id: string, dto: CreatePackageAdjustmentDto, ctx: RequestContext = {}): Promise<PackageAdjustmentDto> {
    return this.ds.transaction(async m => {
      const pkg = await this.loadReviewPackage(user, id, m, true);
      if (pkg.status !== 'OPEN') throw Errors.conflict(`The package is ${pkg.status}; adjustments are made while it is in review`, { status: pkg.status });
      const member = await m.getRepository(DemandPackageMember).findOne({ where: { packageId: pkg.id, childPackageId: dto.memberPackageId, releasedAt: IsNull() } });
      if (!member) throw Errors.badRequest(`${dto.memberPackageId} is not a member of ${pkg.id}`);
      const child = await m.getRepository(DemandPackage).findOne({ where: { id: dto.memberPackageId }, lock: { mode: 'pessimistic_write' } });
      if (child!.status !== 'SUBMITTED') throw Errors.conflict(`${child!.id} is ${child!.status}; only a member waiting for review can be adjusted`, { status: child!.status });
      const lines = await m.getRepository(DemandPackageLine).find({ where: { packageId: child!.id } });
      const line = lines.find(l => l.fertilizerType === dto.fertilizerType);
      if (!line) throw Errors.badRequest(`${child!.id} has no ${dto.fertilizerType} line`);
      const from = Number(line.finalQtl);
      const to = roundTo(dto.newQtl, 2);
      if (to === from) throw Errors.badRequest(`${dto.fertilizerType} is already ${from} qtl`);

      const before = finalLines(lines);
      line.adjustedQtl = to;
      line.finalQtl = to;
      await m.getRepository(DemandPackageLine).update({ packageId: child!.id, fertilizerType: line.fertilizerType }, { adjustedQtl: to, finalQtl: to });
      const after = { ...before, [line.fertilizerType]: to };
      const last = await m.getRepository(DemandPackageVersion).createQueryBuilder('v')
        .select('MAX(v.version)', 'max').where('v.packageId = :id', { id: child!.id }).getRawOne<{ max: number | null }>();
      const version = (Number(last?.max) || 0) + 1;
      const changePct = from > 0 ? roundTo(((to - from) / from) * 100, 2) : null;
      const justification = dto.justification.trim();

      const adjustment = await m.getRepository(DemandPackageAdjustment).save(m.getRepository(DemandPackageAdjustment).create({
        packageId: pkg.id, memberPackageId: child!.id, fertilizerType: line.fertilizerType, fromQtl: from, toQtl: to, changePct, justification,
        level: pkg.unitType, version, authorId: user.id, authorName: user.name
      }));
      await m.getRepository(DemandPackageVersion).insert({
        packageId: child!.id, version, reason: 'ADJUSTMENT', adjustmentId: adjustment.id, linesBefore: before, linesAfter: after,
        createdBy: user.id, createdByName: user.name
      });
      await m.getRepository(DemandPackageMember).update({ id: member.id }, {
        lines: after, approvedQtl: roundTo(Object.values(after).reduce((s, q) => s + q, 0), 2)
      });
      await this.audit.record(user, 'PACKAGE_ADJUSTED', child!.id, {
        old: { [line.fertilizerType]: from }, new: { [line.fertilizerType]: to },
        packageId: pkg.id, changePct, justification, version, adjustmentId: adjustment.id
      }, { ...ctx, unitId: child!.adminUnitId }, m);
      const reviewer = await this.adminUnits.byId(pkg.adminUnitId, m);
      await this.notifications.notify({
        role: OWNER_ROLE[child!.unitType] ?? child!.unitType, unitId: child!.adminUnitId,
        title: `${reviewer.name} adjusted ${line.fertilizerType}: ${from} → ${to} qtl`, message: justification,
        link: child!.unitType === 'KEBELE' ? '/reviews/kebele' : `/reviews/packages/${child!.id}`, channels: ['IN_APP']
      }, m);
      return (await this.adjustmentDtos([adjustment], m))[0];
    });
  }

  // ------------------------------------------------------------------ export

  /** A package as a file: totals by fertilizer type, its members (packages or farmers) and the adjustments (audited). */
  async exportPackage(user: AuthUser, id: string, format: TableExportFormat, ctx: RequestContext = {}) {
    const p = await this.detail(user, id);
    const review = p.unitType !== 'KEBELE';
    const doc: ExportDocument = {
      title: `EFMIS demand package: ${p.unitName} revision ${p.revision} (${p.seasonId})`,
      generatedBy: user.name,
      generatedAt: nowStamp(),
      filters: [['Package', p.id], ['Status', p.status], ['Season', p.seasonName]],
      definitions: [
        ['Approved', 'Sum of the members when they were submitted'],
        ['Adjusted', 'Set by a reviewer adjustment (with its justification)'],
        ['Final', 'What the package carries forward: adjusted where adjusted, approved otherwise'],
        ...DEMAND_DEFINITIONS.filter(([k]) => k === 'Quantities')
      ],
      tables: [
        {
          name: 'Totals',
          headers: ['Fertilizer', 'Approved (qtl)', 'Adjusted (qtl)', 'Final (qtl)', 'Final (MT)'],
          rows: p.lines.map(l => [l.fertilizerType, l.approvedQtl, l.adjustedQtl, l.finalQtl, roundTo(l.finalQtl / 10, 3)])
        },
        review
          ? {
              name: 'Members',
              headers: ['Package', 'Unit', 'Revision', 'Status', 'Final (qtl)', 'Final (MT)', 'By fertilizer (qtl)', 'Submitted', 'Decided'],
              rows: p.childPackages.map(c => [
                c.packageId, c.unitName, c.revision, c.released ? `${c.status} (sent back)` : c.status, c.finalQtl, roundTo(c.finalQtl / 10, 3),
                Object.entries(c.lines).map(([t, q]) => `${t} ${q}`).join('; '), c.submittedAt ? nowStamp(new Date(c.submittedAt)) : '', c.decidedAt ? nowStamp(new Date(c.decidedAt)) : ''
              ])
            }
          : {
              name: 'Farmers',
              headers: ['Farmer ID', 'Farmer', 'Request', 'Approved (qtl)', 'By fertilizer (qtl)'],
              rows: p.members.map(f => [f.farmerId, f.farmerName, f.submissionId, f.approvedQtl, Object.entries(f.lines).map(([t, q]) => `${t} ${q}`).join('; ')])
            },
        {
          name: 'Adjustments',
          headers: ['Member', 'Fertilizer', 'From (qtl)', 'To (qtl)', 'Change %', 'Justification', 'Level', 'By', 'At'],
          rows: p.adjustments.map(a => [a.memberUnitName, a.fertilizerType, a.fromQtl, a.toQtl, a.changePct, a.justification, a.level, a.authorName, nowStamp(new Date(a.createdAt))])
        }
      ]
    };
    await this.audit.record(user, 'DATA_EXPORT', `DEMAND_PACKAGE/${p.id}`, { format, rows: exportRowCount(doc) }, { ...ctx, unitId: p.adminUnitId });
    return { body: await renderTableExport(doc, format), type: TABLE_EXPORT_TYPES[format], fileName: `efmis-${p.id}.${format}` };
  }

  // ------------------------------------------------------------------ comments

  async addComment(user: AuthUser, id: string, dto: CreatePackageCommentDto, ctx: RequestContext = {}): Promise<PackageCommentDto> {
    return this.ds.transaction(async m => {
      const pkg = await this.load(user, id, m);
      const c = await this.comments.add(user, PACKAGE_THREAD, pkg.id, dto.text, dto.parentId ?? null, m);
      await this.audit.record(user, 'PACKAGE_COMMENT_ADDED', pkg.id, { commentId: c.id }, { ...ctx, unitId: pkg.adminUnitId }, m);
      return c;
    });
  }

  // ------------------------------------------------------------------ helpers

  private async seasonOf(seasonId?: string): Promise<string> {
    if (seasonId) return (await this.seasons.byId(seasonId)).id;
    const current = await this.seasons.current();
    if (!current) throw Errors.badRequest('No current season; pass seasonId');
    return current.id;
  }

  /** A package inside the user's area (404 / 403 otherwise). */
  private async load(user: AuthUser, id: string, m: EntityManager, lock = false): Promise<DemandPackage> {
    const pkg = await m.getRepository(DemandPackage).findOne({ where: { id }, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
    if (!pkg) throw Errors.notFound('Demand package');
    assertInScope(user, await this.adminUnits.unitRef(pkg.adminUnitId, m), 'demand_package');
    return pkg;
  }

  /** A woreda / zone package the user may review (their level's permission). */
  private async loadReviewPackage(user: AuthUser, id: string, m: EntityManager, lock = false): Promise<DemandPackage> {
    const pkg = await this.load(user, id, m, lock);
    if (pkg.unitType === 'KEBELE') {
      throw Errors.badRequest(`${pkg.id} is a kebele package: decide on the woreda package it belongs to${pkg.parentPackageId ? ` (${pkg.parentPackageId})` : ''}`);
    }
    const permission = LEVEL_CONFIG[pkg.unitType].permission!;
    if (!can(user, permission)) throw Errors.forbidden(`Reviewing a ${pkg.unitType.toLowerCase()} package requires the ${permission} permission`);
    return pkg;
  }

  private async detailOf(user: AuthUser, pkg: DemandPackage, m: EntityManager): Promise<PackageDetailDto> {
    const fresh = await m.getRepository(DemandPackage).findOneByOrFail({ id: pkg.id });
    const base = await this.packages.toDto(fresh, m);
    const adjustments = await m.getRepository(DemandPackageAdjustment).find({
      where: [{ packageId: fresh.id }, { memberPackageId: fresh.id }], order: { id: 'ASC' }
    });
    const versions = await m.getRepository(DemandPackageVersion).find({ where: { packageId: fresh.id }, order: { version: 'ASC' } });
    return {
      ...base,
      reviewLevel: fresh.unitType === 'KEBELE' ? null : fresh.unitType,
      availableActions: await this.actionsFor(user, fresh, base.childPackages, m),
      adjustments: await this.adjustmentDtos(adjustments, m),
      versions: versions.map(v => ({
        packageId: v.packageId, version: v.version, reason: v.reason, adjustmentId: v.adjustmentId, linesBefore: v.linesBefore,
        linesAfter: v.linesAfter, createdByName: v.createdByName, createdAt: v.createdAt
      })),
      comments: await this.comments.list(PACKAGE_THREAD, fresh.id)
    };
  }

  private async actionsFor(user: AuthUser, pkg: DemandPackage, members: DemandPackageChildDto[], m: EntityManager): Promise<string[]> {
    if (!inScope(user, (await this.adminUnits.unitRef(pkg.adminUnitId, m))!)) return [];
    if (pkg.unitType === 'KEBELE') return pkg.status === 'OPEN' && can(user, 'kebele:review') ? ['SUBMIT'] : [];
    if (!can(user, LEVEL_CONFIG[pkg.unitType].permission!)) return [];
    const paused: PackageStatus = pkg.unitType === 'WOREDA' ? 'HELD' : 'DISPUTED';
    if (pkg.status === paused) return ['RESUME'];
    if (pkg.status !== 'OPEN') return [];
    const waiting = members.filter(c => !c.released && c.status === 'SUBMITTED').length;
    const held = members.some(c => !c.released && c.status === paused); // a member held on its own
    return [
      ...(waiting ? ['APPROVE', 'RETURN', ...(waiting > 1 ? ['PARTIAL_APPROVE'] : []), pkg.unitType === 'WOREDA' ? 'HOLD' : 'DISPUTE'] : []),
      ...(held ? ['RESUME'] : []),
      ...(waiting ? ['ADJUST'] : [])
    ];
  }

  private async adjustmentDtos(rows: DemandPackageAdjustment[], m: EntityManager): Promise<PackageAdjustmentDto[]> {
    if (!rows.length) return [];
    const members = await m.getRepository(DemandPackage).find({ where: { id: In([...new Set(rows.map(r => r.memberPackageId))]) }, relations: ['adminUnit'] });
    const names = new Map(members.map(p => [p.id, p.adminUnit?.name ?? p.adminUnitId]));
    return rows.map(a => ({
      id: a.id, packageId: a.packageId, memberPackageId: a.memberPackageId, memberUnitName: names.get(a.memberPackageId) ?? a.memberPackageId,
      fertilizerType: a.fertilizerType, fromQtl: Number(a.fromQtl), toQtl: Number(a.toQtl), changePct: a.changePct === null ? null : Number(a.changePct),
      justification: a.justification, level: a.level, version: a.version, authorName: a.authorName, createdAt: a.createdAt
    }));
  }
}
