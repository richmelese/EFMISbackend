import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { Role } from '../../common/constants/permissions';
import { Errors } from '../../common/utils/errors';
import { roundTo } from '../../common/utils/decimal';
import { assertInScope, scopeCondition } from '../../common/utils/scope';
import { shortId, stamp } from '../../common/utils/helpers';
import { DomainEvents } from '../../common/events';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { SeasonsService } from '../seasons/seasons.service';
import { WorkflowService } from '../workflow/workflow.service';
import { WorkflowCase } from '../workflow/entities/workflow-case.entity';
import { OutboxService } from '../outbox/outbox.service';
import { SignaturesService } from '../signatures/signatures.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { Season } from '../seasons/entities/season.entity';
import { DemandSubmission } from '../demand/entities/demand-submission.entity';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { DemandReviewedEvent } from '../demand/events/demand-reviewed.event';
import { DemandSubmissionResponseDto, DemandLineResponseDto } from '../demand/dto/demand-submission-response.dto';
import {
  ReviewDemandSubmissionDto,
  BulkReviewDemandDto,
  BulkReviewItemResultDto,
  BulkReviewResponseDto,
  KebeleDemandMetricsDto,
  KebeleDemandMetricsQueryDto,
  ReopenDemandDto,
  ReopenDemandResultDto
} from './dto/kebele-review.dto';

type ReviewAction = 'APPROVE' | 'PARTIAL_APPROVE' | 'REQUEST_REVISION' | 'REJECT';

const FARMER_LEVEL_AFTER: Record<ReviewAction, string> = {
  APPROVE: 'Kebele Approved',
  PARTIAL_APPROVE: 'Partially Approved • Revision Requested',
  REQUEST_REVISION: 'Returned for Revision',
  REJECT: 'Rejected by Kebele'
};

@Injectable()
export class KebeleReviewService {
  private readonly logger = new Logger(KebeleReviewService.name);

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(DemandSubmission) private readonly submissionsRepo: Repository<DemandSubmission>,
    @InjectRepository(DemandLine) private readonly linesRepo: Repository<DemandLine>,
    @InjectRepository(Farmer) private readonly farmersRepo: Repository<Farmer>,
    @InjectRepository(Farm) private readonly farmsRepo: Repository<Farm>,
    @InjectRepository(Season) private readonly seasonsRepo: Repository<Season>,
    private readonly adminUnits: AdminUnitsService,
    private readonly seasons: SeasonsService,
    private readonly signatures: SignaturesService,
    private readonly workflow: WorkflowService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly events: DomainEvents
  ) {}

  async queue(user: AuthUser, query?: { seasonId?: string; adminUnitId?: string }): Promise<DemandSubmissionResponseDto[]> {
    const qb = this.submissionsRepo
      .createQueryBuilder('ds')
      .leftJoinAndSelect('ds.lines', 'dl')
      .leftJoinAndSelect('ds.farmer', 'f')
      .leftJoinAndSelect('ds.season', 's')
      .where('f.deleted = false');

    if (query?.seasonId) {
      qb.andWhere('ds.seasonId = :seasonId', { seasonId: query.seasonId });
    }

    if (query?.adminUnitId) {
      assertInScope(user, await this.adminUnits.unitRef(query.adminUnitId), 'admin_unit');
      qb.andWhere('ds.adminUnitId = :adminUnitId', { adminUnitId: query.adminUnitId });
    }
    const scope = scopeCondition(user, 'ds', 'adminUnitId');
    qb.andWhere(scope.sql, scope.params);

    qb.orderBy('ds.createdAt', 'DESC');
    const items = await qb.getMany();
    return Promise.all(items.map((i) => this.toResponse(i)));
  }

  async get(user: AuthUser, id: string): Promise<DemandSubmissionResponseDto> {
    const sub = await this.submissionsRepo.findOne({
      where: { id },
      relations: ['lines', 'farmer', 'season']
    });

    if (!sub) {
      throw Errors.notFound(`Seasonal demand submission ${id} not found`);
    }

    const ref = await this.adminUnits.unitRef(sub.adminUnitId);
    assertInScope(user, ref, 'demand_submission');

    return this.toResponse(sub);
  }

  async review(user: AuthUser, id: string, dto: ReviewDemandSubmissionDto): Promise<DemandSubmissionResponseDto> {
    const reviewedAt = new Date();

    const saved = await this.ds.transaction(async (m) => {
      const subRepo = m.getRepository(DemandSubmission);
      const sub = await subRepo.findOne({
        where: { id },
        relations: ['lines', 'farmer', 'season']
      });

      if (!sub) {
        throw Errors.notFound(`Demand submission ${id} not found`);
      }

      const ref = await this.adminUnits.unitRef(sub.adminUnitId);
      assertInScope(user, ref, 'demand_submission');

      if (sub.status !== 'SUBMITTED') {
        throw Errors.conflict(`Only a submitted request can be reviewed; this one is ${sub.status}`);
      }

      if (dto.action === 'REQUEST_REVISION' || dto.action === 'REJECT' || dto.action === 'PARTIAL_APPROVE') {
        if (!dto.comments || dto.comments.trim().length === 0) {
          throw Errors.badRequest(`Comments are mandatory when decision is ${dto.action}`);
        }
      }

      const decisionOf = (type: string) => dto.lines?.find((l) => l.fertilizerType === type)?.decision;
      if (dto.action === 'PARTIAL_APPROVE') {
        const open = sub.lines.filter((l) => l.status !== 'APPROVED');
        if (open.some((l) => !decisionOf(l.fertilizerType))) {
          throw Errors.badRequest('Partial approval needs a decision (APPROVE or REVISION) for every open line');
        }
        if (
          !open.some((l) => decisionOf(l.fertilizerType) === 'APPROVE') ||
          !open.some((l) => decisionOf(l.fertilizerType) === 'REVISION')
        ) {
          throw Errors.badRequest('Partial approval approves some lines and returns the others; use Approve or Request revision otherwise');
        }
      }

      let signatureResult: any = null;
      if (dto.action === 'APPROVE' || dto.action === 'PARTIAL_APPROVE') {
        if (!dto.pin) {
          throw Errors.badRequest('Approval requires an electronic signature PIN');
        }
        signatureResult = await this.signatures.sign(
          user,
          { pin: dto.pin },
          'DEMAND_SUBMISSION',
          sub.id,
          {
            action: dto.action,
            lines: dto.lines || [],
            comments: dto.comments
          },
          m
        );
      }

      let totalApproved = 0;
      for (const line of sub.lines) {
        const lineOverride = dto.lines?.find((l) => l.fertilizerType === line.fertilizerType);
        const approveLine =
          dto.action !== 'REJECT' &&
          (line.status === 'APPROVED' ||
            dto.action === 'APPROVE' ||
            (dto.action === 'PARTIAL_APPROVE' && lineOverride?.decision === 'APPROVE'));

        if (dto.action === 'REJECT') {
          line.approvedQtl = 0;
          line.status = null;
          line.reviewComment = lineOverride?.comments || null;
        } else if (line.status === 'APPROVED') {
        } else if (approveLine) {
          if (lineOverride && lineOverride.approvedQtl !== undefined && lineOverride.approvedQtl !== null) {
            line.approvedQtl = roundTo(Number(lineOverride.approvedQtl), 2);
          } else {
            line.approvedQtl = roundTo(Number(line.requestedQtl), 2);
          }
          line.status = 'APPROVED';
          line.reviewComment = lineOverride?.comments || null;
        } else {
          line.approvedQtl = null;
          line.status = 'REVISION_REQUESTED';
          line.reviewComment = lineOverride?.comments || dto.comments || null;
        }
        if (approveLine) totalApproved += Number(line.approvedQtl ?? 0);

        await m.getRepository(DemandLine).save(line);
      }

      if (dto.action === 'APPROVE') {
        sub.status = 'KEBELE_APPROVED';
        sub.totalApprovedQtl = roundTo(totalApproved, 2);
      } else if (dto.action === 'PARTIAL_APPROVE') {
        sub.status = 'PARTIALLY_APPROVED';
        sub.totalApprovedQtl = roundTo(totalApproved, 2);
      } else if (dto.action === 'REQUEST_REVISION') {
        sub.status = 'REVISION_REQUESTED';
        sub.totalApprovedQtl = null;
      } else if (dto.action === 'REJECT') {
        sub.status = 'REJECTED';
        sub.totalApprovedQtl = 0;
      }

      if (dto.comments) {
        sub.notes = sub.notes ? `${sub.notes}\n[Review]: ${dto.comments}` : `[Review]: ${dto.comments}`;
      }

      await m.getRepository(DemandSubmission).save(sub);
      await this.setFarmerLevel(sub, dto.action, m);

      try {
        const fdRepo = m.getRepository(FarmerDemand);
        if (typeof fdRepo.save === 'function') {
          for (const line of sub.lines) {
            const legacyType = line.fertilizerType === 'NPS_B' ? 'NPSB' : line.fertilizerType;
            const existingFd = await fdRepo.findOne({
              where: { farmerId: sub.farmerId, type: legacyType }
            });
            const lineStatus = dto.action === 'REJECT' ? 'REJECTED' : (line.status ?? 'REVISION_REQUESTED');
            if (existingFd) {
              existingFd.approvedQtl = line.approvedQtl;
              existingFd.status = lineStatus;

              existingFd.reviewComment = dto.action === 'PARTIAL_APPROVE' ? line.reviewComment : dto.comments || null;
              await fdRepo.save(existingFd);
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to sync review status to farmer_demands: ${err?.message}`);
      }

      try {
        const wfCase = await m.getRepository(WorkflowCase).findOne({
          where: { entityType: 'DEMAND_SUBMISSION', entityId: sub.id, closedAt: IsNull() }
        });
        if (wfCase) {
          await this.workflow.act(
            user,
            wfCase.id,
            dto.action,
            {
              comments: dto.comments,
              pin: dto.pin
            },
            {},
            m
          );
        }
      } catch (err: any) {
        this.logger.warn(`Workflow act for submission ${sub.id}: ${err?.message}`);
      }

      await this.audit.record(
        user,
        `DEMAND_${dto.action}`,
        sub.id,
        {
          submissionId: sub.id,
          farmerId: sub.farmerId,
          seasonId: sub.seasonId,
          action: dto.action,
          totalApprovedQtl: sub.totalApprovedQtl,
          signatureId: signatureResult?.id ?? null,
          comments: dto.comments ?? null,
          lines: sub.lines.map((l) => ({ fertilizerType: l.fertilizerType, requestedQtl: l.requestedQtl, approvedQtl: l.approvedQtl }))
        },
        { unitId: sub.adminUnitId },
        m
      );

      await this.events.publish(
        new DemandReviewedEvent(
          sub.id,
          sub.farmerId,
          sub.seasonId,
          sub.adminUnitId,
          dto.action,
          sub.totalApprovedQtl ?? 0,
          user.id,
          reviewedAt,
          signatureResult?.id,
          dto.comments
        ),
        m
      );

      const daRecipientId = sub.submittedBy;
      await this.outbox.enqueue(
        {
          channel: 'EMAIL',
          payload: {
            type: `DEMAND_${dto.action}`,
            submissionId: sub.id,
            farmerId: sub.farmerId,
            action: dto.action,
            targetUserId: daRecipientId,
            message: `Demand submission ${sub.id} has been ${dto.action.toLowerCase().replace('_', ' ')} by Kebele office.`
          },
          dedupeKey: `DEMAND_REVIEW_${sub.id}_${dto.action}`
        },
        m
      );

      const farmerName = sub.farmer ? `${sub.farmer.firstName} ${sub.farmer.lastName}` : sub.farmerId;
      const returned = sub.lines.filter((l) => l.status === 'REVISION_REQUESTED').map((l) => l.fertilizerType);
      const actionTitle =
        dto.action === 'APPROVE'
          ? `Demand for ${farmerName} approved by Kebele`
          : dto.action === 'PARTIAL_APPROVE'
            ? `Demand for ${farmerName} partially approved`
            : dto.action === 'REQUEST_REVISION'
              ? `Revision requested for ${farmerName}`
              : `Demand for ${farmerName} rejected`;
      const actionMsg =
        dto.action === 'APPROVE'
          ? `Demand submission ${sub.id} approved (${sub.totalApprovedQtl ?? 0} qtl).`
          : dto.action === 'PARTIAL_APPROVE'
            ? `${sub.totalApprovedQtl ?? 0} qtl approved; revise ${returned.join(', ')}. Feedback: ${dto.comments}`
            : dto.action === 'REQUEST_REVISION'
              ? `Feedback: ${dto.comments || 'Please revise requested demand lines.'}`
              : `Reason: ${dto.comments || 'Submission rejected by Kebele Agricultural Office.'}`;

      await this.notifications.notify(
        {
          userId: daRecipientId,
          role: Role.DA,
          unitId: sub.adminUnitId,
          title: actionTitle,
          message: actionMsg,
          link: `/farmers/${sub.farmerId}`,
          channels: ['IN_APP', 'EMAIL']
        },
        m
      );

      return sub;
    });

    return this.get(user, saved.id);
  }

  async reopen(user: AuthUser, dto: ReopenDemandDto): Promise<ReopenDemandResultDto> {
    const comments = dto.comments.trim();
    if (comments.length < 5) throw Errors.badRequest('Explain why the requests are reopened (at least 5 characters)');
    const ids = [...new Set(dto.submissionIds)];
    return this.ds.transaction(async (m) => {
      const subs = await m.getRepository(DemandSubmission).find({ where: { id: In(ids) }, relations: ['lines', 'season'] });
      const missing = ids.find((id) => !subs.some((s) => s.id === id));
      if (missing) throw Errors.notFound(`Demand submission ${missing} not found`);
      const packaged: Array<{ submission_id: string }> = await m.query(
        `SELECT submission_id FROM demand_package_members WHERE submission_id = ANY($1) AND released_at IS NULL`,
        [ids]
      );
      for (const sub of subs) {
        assertInScope(user, await this.adminUnits.unitRef(sub.adminUnitId), 'demand_submission');
        if (sub.status !== 'KEBELE_APPROVED')
          throw Errors.conflict(`Only a kebele-approved request can be reopened; ${sub.id} is ${sub.status}`);
        if (packaged.some((p) => p.submission_id === sub.id)) {
          throw Errors.conflict(`${sub.id} is in a package submitted to the woreda; it can be reopened once the woreda returns it`);
        }
      }
      const reviewedAt = new Date();
      for (const sub of subs) {
        for (const line of sub.lines) {
          line.approvedQtl = null;
          line.status = null;
          line.reviewComment = null;
          await m.getRepository(DemandLine).save(line);
        }
        sub.status = 'SUBMITTED';
        sub.totalApprovedQtl = null;
        sub.notes = sub.notes ? `${sub.notes}\n[Reopened]: ${comments}` : `[Reopened]: ${comments}`;
        await m.getRepository(DemandSubmission).save(sub);
        if (sub.season?.isCurrent) await m.getRepository(Farmer).update({ id: sub.farmerId }, { approvalLevel: 'Pending Kebele Review' });
        await m
          .getRepository(FarmerDemand)
          .update({ farmerId: sub.farmerId }, { approvedQtl: null, reviewComment: null, status: 'PENDING_REVIEW' });
        const wfCase = await m.getRepository(WorkflowCase).findOne({
          where: { entityType: 'DEMAND_SUBMISSION', entityId: sub.id, status: 'KEBELE_APPROVED' },
          order: { createdAt: 'DESC' }
        });
        if (wfCase) await this.workflow.act(user, wfCase.id, 'REOPEN', { comments }, {}, m);
        await this.audit.record(
          user,
          'DEMAND_REOPEN',
          sub.id,
          { submissionId: sub.id, farmerId: sub.farmerId, seasonId: sub.seasonId, comments },
          { unitId: sub.adminUnitId },
          m
        );
        await this.events.publish(
          new DemandReviewedEvent(sub.id, sub.farmerId, sub.seasonId, sub.adminUnitId, 'REOPEN', 0, user.id, reviewedAt, null, comments),
          m
        );
      }
      return { reopened: subs.map((s) => s.id) };
    });
  }

  async bulkReview(user: AuthUser, dto: BulkReviewDemandDto): Promise<BulkReviewResponseDto> {
    if (!dto.submissionIds || dto.submissionIds.length === 0) {
      throw Errors.badRequest('At least one submission ID must be provided');
    }
    if (dto.submissionIds.length > 100) {
      throw Errors.badRequest('Bulk review is capped at a maximum of 100 submissions per batch (REQ-1.1-007)');
    }
    if ((dto.action === 'REJECT' || dto.action === 'REQUEST_REVISION') && (!dto.commonComments || dto.commonComments.trim().length === 0)) {
      throw Errors.badRequest(`Common comments are mandatory when bulk action is ${dto.action}`);
    }

    const batchId = shortId('BATCH-REV');
    const reviewedAt = new Date();

    const targetRef = await this.adminUnits.unitRef(dto.targetAdminUnitId);
    assertInScope(user, targetRef, 'admin_unit');

    return this.ds.transaction(async (m) => {
      const submissions = await m.getRepository(DemandSubmission).find({
        where: { id: In(dto.submissionIds) },
        relations: ['lines', 'farmer', 'season']
      });

      if (submissions.length !== dto.submissionIds.length) {
        throw Errors.notFound('One or more demand submissions in the batch could not be found');
      }

      for (const sub of submissions) {
        if (sub.adminUnitId !== dto.targetAdminUnitId) {
          throw Errors.badRequest(`Submission ${sub.id} belongs to unit ${sub.adminUnitId}, not target unit ${dto.targetAdminUnitId}`);
        }
        if (sub.seasonId !== dto.targetSeasonId) {
          throw Errors.badRequest(`Submission ${sub.id} belongs to season ${sub.seasonId}, not target season ${dto.targetSeasonId}`);
        }
        const subRef = await this.adminUnits.unitRef(sub.adminUnitId);
        assertInScope(user, subRef, 'demand_submission');
        if (sub.status !== 'SUBMITTED') {
          throw Errors.conflict(`Submission ${sub.id} is ${sub.status}; only submitted requests can be reviewed`);
        }
      }

      let signatureResult: any = null;
      if (dto.action === 'APPROVE') {
        if (!dto.pin) {
          throw Errors.badRequest('Approval requires an electronic signature PIN');
        }
        signatureResult = await this.signatures.sign(
          user,
          { pin: dto.pin },
          'DEMAND_SUBMISSION_BATCH',
          batchId,
          {
            action: dto.action,
            submissionIds: dto.submissionIds,
            batchSize: dto.submissionIds.length
          },
          m
        );
      }

      let totalApprovedBatchQtl = 0;
      const results: BulkReviewItemResultDto[] = [];
      const fdRepo = m.getRepository(FarmerDemand);

      for (const sub of submissions) {
        let totalApproved = 0;

        for (const line of sub.lines) {
          if (dto.action === 'REJECT') {
            line.approvedQtl = 0;
            line.status = null;
          } else if (line.status === 'APPROVED') {
            totalApproved += Number(line.approvedQtl ?? 0);
          } else if (dto.action === 'APPROVE') {
            line.approvedQtl = roundTo(Number(line.requestedQtl), 2);
            line.status = 'APPROVED';
            totalApproved += Number(line.approvedQtl);
          } else {
            line.approvedQtl = null;
            line.status = 'REVISION_REQUESTED';
            line.reviewComment = dto.commonComments || null;
          }
          await m.getRepository(DemandLine).save(line);
        }

        if (dto.action === 'APPROVE') {
          sub.status = 'KEBELE_APPROVED';
          sub.totalApprovedQtl = roundTo(totalApproved, 2);
          totalApprovedBatchQtl += sub.totalApprovedQtl;
        } else if (dto.action === 'REQUEST_REVISION') {
          sub.status = 'REVISION_REQUESTED';
          sub.totalApprovedQtl = null;
        } else if (dto.action === 'REJECT') {
          sub.status = 'REJECTED';
          sub.totalApprovedQtl = 0;
        }

        if (dto.commonComments) {
          sub.notes = sub.notes
            ? `${sub.notes}\n[Bulk Review ${batchId}]: ${dto.commonComments}`
            : `[Bulk Review ${batchId}]: ${dto.commonComments}`;
        }

        await m.getRepository(DemandSubmission).save(sub);
        await this.setFarmerLevel(sub, dto.action, m);

        try {
          if (typeof fdRepo.save === 'function') {
            for (const line of sub.lines) {
              const legacyType = line.fertilizerType === 'NPS_B' ? 'NPSB' : line.fertilizerType;
              const existingFd = await fdRepo.findOne({
                where: { farmerId: sub.farmerId, type: legacyType }
              });
              const lineStatus = dto.action === 'APPROVE' ? 'APPROVED' : dto.action === 'REJECT' ? 'REJECTED' : 'REVISION_REQUESTED';
              if (existingFd) {
                existingFd.approvedQtl = line.approvedQtl;
                existingFd.status = lineStatus;
                existingFd.reviewComment = dto.commonComments || null;
                await fdRepo.save(existingFd);
              }
            }
          }
        } catch (err: any) {
          this.logger.warn(`Failed to sync bulk review status to farmer_demands: ${err?.message}`);
        }

        try {
          const wfCase = await m.getRepository(WorkflowCase).findOne({
            where: { entityType: 'DEMAND_SUBMISSION', entityId: sub.id, closedAt: IsNull() }
          });
          if (wfCase) {
            await this.workflow.act(user, wfCase.id, dto.action, { comments: dto.commonComments, pin: dto.pin }, {}, m);
          }
        } catch (err: any) {
          this.logger.warn(`Workflow act for submission ${sub.id}: ${err?.message}`);
        }

        await this.audit.record(
          user,
          `DEMAND_BULK_${dto.action}`,
          sub.id,
          {
            batchId,
            submissionId: sub.id,
            farmerId: sub.farmerId,
            seasonId: sub.seasonId,
            action: dto.action,
            totalApprovedQtl: sub.totalApprovedQtl,
            signatureId: signatureResult?.id ?? null,
            comments: dto.commonComments ?? null
          },
          { unitId: sub.adminUnitId },
          m
        );

        await this.events.publish(
          new DemandReviewedEvent(
            sub.id,
            sub.farmerId,
            sub.seasonId,
            sub.adminUnitId,
            dto.action,
            sub.totalApprovedQtl ?? 0,
            user.id,
            reviewedAt,
            signatureResult?.id,
            dto.commonComments
          ),
          m
        );

        if (sub.submittedBy) {
          await this.outbox.enqueue(
            {
              channel: 'EMAIL',
              payload: {
                type: `DEMAND_${dto.action}`,
                batchId,
                submissionId: sub.id,
                farmerId: sub.farmerId,
                action: dto.action,
                targetUserId: sub.submittedBy,
                message: `Demand submission ${sub.id} has been ${dto.action.toLowerCase().replace('_', ' ')} in bulk batch ${batchId}.`
              },
              dedupeKey: `DEMAND_BULK_REVIEW_${batchId}_${sub.id}`
            },
            m
          );

          await this.notifications.notify(
            {
              userId: sub.submittedBy,
              role: Role.DA,
              unitId: sub.adminUnitId,
              title: `Bulk review: ${dto.action.toLowerCase().replace('_', ' ')} for submission ${sub.id}`,
              message: `Demand submission ${sub.id} was processed in bulk review batch ${batchId}. Action: ${dto.action}`,
              link: `/farmers/${sub.farmerId}`,
              channels: ['IN_APP']
            },
            m
          );
        }

        results.push({
          submissionId: sub.id,
          status: sub.status,
          success: true
        });
      }

      return {
        batchId,
        totalProcessed: submissions.length,
        successCount: results.filter((r) => r.success).length,
        failureCount: results.filter((r) => !r.success).length,
        totalApprovedQtl: roundTo(totalApprovedBatchQtl, 2),
        signatureId: signatureResult?.id,
        results
      };
    });
  }

  async getKebeleMetrics(user: AuthUser, query: KebeleDemandMetricsQueryDto): Promise<KebeleDemandMetricsDto> {
    const unitId = query.adminUnitId || user.kebeleId || user.adminUnitId;
    if (!unitId) {
      throw Errors.badRequest('Kebele administrative unit ID is required');
    }

    const unit = await this.adminUnits.byId(unitId);
    const unitRef = await this.adminUnits.unitRef(unit);
    assertInScope(user, unitRef, 'admin_unit');

    let season: Season | null = null;
    if (query.seasonId) {
      season = await this.seasonsRepo.findOne({
        where: [{ id: query.seasonId }, { name: query.seasonId }]
      });
    }
    if (!season) {
      season = await this.seasons.current();
    }
    if (!season) {
      throw Errors.badRequest('Active agricultural season could not be resolved');
    }

    const submissions = await this.submissionsRepo.find({
      where: {
        adminUnitId: unit.id,
        seasonId: season.id,
        farmer: { deleted: false }
      },
      relations: ['lines', 'farmer']
    });

    let pendingCount = 0;
    let approvedCount = 0;
    let revisionCount = 0;
    let partialCount = 0;
    let rejectedCount = 0;
    let totalRequestedQtl = 0;
    let totalApprovedQtl = 0;
    let anomalyCount = 0;
    const approvalDurationsHours: number[] = [];

    const totalSubmissions = submissions.length;

    for (const sub of submissions) {
      totalRequestedQtl += Number(sub.totalRequestedQtl || 0);
      if (sub.totalApprovedQtl) {
        totalApprovedQtl += Number(sub.totalApprovedQtl || 0);
      }

      if (sub.status === 'SUBMITTED') {
        pendingCount++;
      } else if (sub.status === 'KEBELE_APPROVED') {
        approvedCount++;
      } else if (sub.status === 'REVISION_REQUESTED') {
        revisionCount++;
      } else if (sub.status === 'PARTIALLY_APPROVED') {
        partialCount++;
      } else if (sub.status === 'REJECTED') {
        rejectedCount++;
      }

      if (sub.status === 'KEBELE_APPROVED' && sub.submittedAt && sub.updatedAt) {
        const start = new Date(sub.submittedAt).getTime();
        const end = new Date(sub.updatedAt).getTime();
        const diffHours = (end - start) / (1000 * 60 * 60);
        if (diffHours >= 0) {
          approvalDurationsHours.push(diffHours);
        }
      }

      const hasFlags = sub.qualityFlags && sub.qualityFlags.length > 0;
      const hasExceedingLine = (sub.lines || []).some(
        (l) => Number(l.recommendedQtl) > 0 && Number(l.requestedQtl) > Number(l.recommendedQtl) * 1.15
      );
      if (hasFlags || hasExceedingLine) {
        anomalyCount++;
      }
    }

    const approvalRatePct = totalSubmissions > 0 ? roundTo((approvedCount / totalSubmissions) * 100, 1) : 0;

    const avgTimeToApprovalHours =
      approvalDurationsHours.length > 0 ? roundTo(approvalDurationsHours.reduce((s, h) => s + h, 0) / approvalDurationsHours.length, 1) : 0;

    return {
      adminUnitId: unit.id,
      adminUnitName: unit.name,
      seasonId: season.id,
      seasonCode: season.id,
      pendingCount,
      approvedCount,
      revisionCount,
      partialCount,
      rejectedCount,
      totalSubmissions,
      approvalRatePct,
      avgTimeToApprovalHours,
      anomalyCount,
      totalRequestedQtl: roundTo(totalRequestedQtl, 2),
      totalApprovedQtl: roundTo(totalApprovedQtl, 2)
    };
  }

  private async setFarmerLevel(sub: DemandSubmission, action: ReviewAction, m: EntityManager): Promise<void> {
    const season = sub.season ?? (await m.getRepository(Season).findOne({ where: { id: sub.seasonId } }));
    if (!season?.isCurrent) return;
    await m.getRepository(Farmer).update({ id: sub.farmerId }, { approvalLevel: FARMER_LEVEL_AFTER[action] });
  }

  private async toResponse(sub: DemandSubmission): Promise<DemandSubmissionResponseDto> {
    let farmSizeHa = 0;
    const farms = await this.farmsRepo.find({ where: { farmerId: sub.farmerId, active: true } });
    if (farms.length > 0) {
      farmSizeHa = roundTo(
        farms.reduce((s, f) => s + Number(f.sizeHa || 0), 0),
        2
      );
    }

    const lines: DemandLineResponseDto[] = (sub.lines || []).map((l) => ({
      id: l.id,
      submissionId: l.submissionId,
      fertilizerType: l.fertilizerType,
      requestedQtl: Number(l.requestedQtl),
      recommendedQtl: Number(l.recommendedQtl),
      approvedQtl: l.approvedQtl !== null && l.approvedQtl !== undefined ? Number(l.approvedQtl) : null,
      status: l.status ?? null,
      reviewComment: l.reviewComment ?? null,
      qualityFlags: l.qualityFlags || [],
      createdAt: stamp(l.createdAt)!,
      updatedAt: stamp(l.updatedAt)!
    }));

    const farmer = sub.farmer
      ? {
          id: sub.farmer.id,
          name: sub.farmer.name,
          phone: sub.farmer.phone,
          gender: sub.farmer.gender,
          kebele: sub.farmer.kebele,
          kebeleId: sub.farmer.kebeleId,
          adminUnitId: sub.farmer.adminUnitId
        }
      : undefined;

    return {
      id: sub.id,
      farmerId: sub.farmerId,
      seasonId: sub.seasonId,
      seasonName: sub.season?.name,
      adminUnitId: sub.adminUnitId,
      status: sub.status,
      qualityFlags: sub.qualityFlags || [],
      notes: sub.notes,
      totalRequestedQtl: Number(sub.totalRequestedQtl),
      totalRecommendedQtl: Number(sub.totalRecommendedQtl),
      totalApprovedQtl: sub.totalApprovedQtl !== null && sub.totalApprovedQtl !== undefined ? Number(sub.totalApprovedQtl) : null,
      submittedAt: stamp(sub.submittedAt),
      submittedBy: sub.submittedBy,
      createdAt: stamp(sub.createdAt)!,
      updatedAt: stamp(sub.updatedAt)!,
      lines,
      farmer,
      farmSizeHa
    };
  }
}
