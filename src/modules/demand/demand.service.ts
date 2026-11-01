import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { roundTo } from '../../common/utils/decimal';
import { assertInScope, scopeCondition } from '../../common/utils/scope';
import { shortId, stamp } from '../../common/utils/helpers';
import { DomainEvents } from '../../common/events';
import { Role } from '../../common/constants/permissions';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { SeasonsService } from '../seasons/seasons.service';
import { WorkflowService } from '../workflow/workflow.service';
import { WorkflowCase } from '../workflow/entities/workflow-case.entity';
import { WorkflowAdvanced } from '../workflow/workflow.types';
import { OutboxService } from '../outbox/outbox.service';
import { SignaturesService } from '../signatures/signatures.service';
import { AuditService } from '../audit/audit.service';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { Season } from '../seasons/entities/season.entity';
import { DemandSubmission, DemandSubmissionStatus } from './entities/demand-submission.entity';
import { DemandLine } from './entities/demand-line.entity';
import { CreateDemandLineDto, CreateDemandSubmissionDto } from './dto/create-demand-submission.dto';
import { UpdateDemandSubmissionDto } from './dto/update-demand-submission.dto';
import { CloneDemandSubmissionDto } from './dto/clone-demand-submission.dto';
import { ReviewDemandSubmissionDto } from './dto/review-demand-submission.dto';
import { BulkReviewDemandDto, BulkReviewItemResultDto, BulkReviewResponseDto } from './dto/bulk-review-demand.dto';
import { KebeleDemandMetricsDto, KebeleDemandMetricsQueryDto } from './dto/kebele-demand-metrics.dto';
import {
  DemandSubmissionResponseDto,
  DemandLineResponseDto,
  ListDemandSubmissionsQueryDto
} from './dto/demand-submission-response.dto';
import { RecommendationService } from './recommendation.service';
import { QualityFlagsService } from './quality-flags.service';
import { AgronomicRecommendationDto } from './dto/recommendation-response.dto';
import { DemandSubmittedEvent } from './events/demand-submitted.event';
import { DemandReviewedEvent } from './events/demand-reviewed.event';

@Injectable()
export class DemandService implements OnModuleInit {
  private readonly logger = new Logger('DemandService');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(DemandSubmission) private readonly submissionsRepo: Repository<DemandSubmission>,
    @InjectRepository(DemandLine) private readonly linesRepo: Repository<DemandLine>,
    @InjectRepository(Farmer) private readonly farmersRepo: Repository<Farmer>,
    @InjectRepository(Farm) private readonly farmsRepo: Repository<Farm>,
    @InjectRepository(Season) private readonly seasonsRepo: Repository<Season>,
    private readonly adminUnits: AdminUnitsService,
    private readonly seasons: SeasonsService,
    private readonly recommendations: RecommendationService,
    private readonly qualityFlags: QualityFlagsService,
    private readonly workflow: WorkflowService,
    private readonly outbox: OutboxService,
    private readonly events: DomainEvents,
    private readonly signatures: SignaturesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService
  ) {}

  onModuleInit() {
    this.events.subscribe(WorkflowAdvanced, async (e, m) => {
      if (e.definition === 'FARMER_DEMAND_REVIEW' && e.entityType === 'DEMAND_SUBMISSION') {
        const repo = m ? m.getRepository(DemandSubmission) : this.submissionsRepo;
        const statusMap: Record<string, DemandSubmissionStatus> = {
          PENDING_KEBELE_REVIEW: 'SUBMITTED',
          KEBELE_APPROVED: 'KEBELE_APPROVED',
          APPROVED: 'KEBELE_APPROVED',
          REVISION_REQUESTED: 'REVISION_REQUESTED',
          REJECTED: 'REJECTED'
        };
        const mappedStatus = statusMap[e.toStatus];
        if (mappedStatus) {
          await repo.update({ id: e.entityId }, { status: mappedStatus });
        }
      }
    });
  }

  /**
   * List demand submissions scoped to user's administrative unit.
   */
  async list(user: AuthUser, query: ListDemandSubmissionsQueryDto): Promise<DemandSubmissionResponseDto[]> {
    const qb = this.submissionsRepo
      .createQueryBuilder('ds')
      .leftJoinAndSelect('ds.lines', 'dl')
      .leftJoinAndSelect('ds.farmer', 'f')
      .leftJoinAndSelect('ds.season', 's');

    const s = scopeCondition(user, 'ds', 'admin_unit_id');
    qb.where(s.sql, s.params);

    // Default to active season if not specified
    if (query.seasonId) {
      qb.andWhere('(ds.season_id = :seasonId OR s.name = :seasonId)', { seasonId: query.seasonId });
    } else {
      const current = await this.seasons.current();
      if (current) {
        qb.andWhere('ds.season_id = :currentSeasonId', { currentSeasonId: current.id });
      }
    }

    if (query.status) {
      qb.andWhere('ds.status = :status', { status: query.status });
    }

    if (query.farmerId) {
      qb.andWhere('ds.farmer_id = :farmerId', { farmerId: query.farmerId });
    }

    if (query.adminUnitId) {
      qb.andWhere('ds.admin_unit_id = :adminUnitId', { adminUnitId: query.adminUnitId });
    }

    qb.orderBy('ds.created_at', 'DESC');

    const submissions = await qb.getMany();
    return Promise.all(submissions.map(sub => this.toResponse(sub)));
  }

  /**
   * Retrieve a single demand submission by ID.
   */
  async get(user: AuthUser, id: string): Promise<DemandSubmissionResponseDto> {
    const sub = await this.submissionsRepo.findOne({
      where: { id },
      relations: ['lines', 'farmer', 'season']
    });

    if (!sub) throw Errors.notFound('DemandSubmission');

    const unitRef = await this.adminUnits.unitRef(sub.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'demand submission');

    return this.toResponse(sub);
  }

  /**
   * Retrieve agronomic recommendation for a farmer.
   */
  async getRecommendation(user: AuthUser, farmerId: string): Promise<AgronomicRecommendationDto> {
    const farmer = await this.farmersRepo.findOne({ where: { id: farmerId, deleted: false } });
    if (!farmer) throw Errors.notFound('Farmer');

    const unitRef = await this.adminUnits.unitRef(farmer.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'farmer recommendation');

    return this.recommendations.calculateForFarmer(farmerId);
  }

  /**
   * Create or update a seasonal submission for a farmer with agronomic recommendation and quality flag evaluation.
   */
  async createOrUpdate(user: AuthUser, dto: CreateDemandSubmissionDto): Promise<DemandSubmissionResponseDto> {
    const farmer = await this.farmersRepo.findOne({ where: { id: dto.farmerId, deleted: false } });
    if (!farmer) throw Errors.notFound('Farmer');

    const unitRef = await this.adminUnits.unitRef(farmer.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'farmer');

    // Resolve season
    let season: Season | null = null;
    if (dto.seasonId) {
      season = await this.seasonsRepo.findOne({
        where: [{ id: dto.seasonId }, { name: dto.seasonId }]
      });
      if (!season) throw Errors.badRequest(`Season "${dto.seasonId}" not found`);
    } else {
      season = await this.seasons.current();
      if (!season) throw Errors.badRequest('No active agricultural season found');
    }

    // Active farms for agronomic and certificate verification
    const farms = await this.farmsRepo.find({ where: { farmerId: farmer.id, active: true } });
    const recommendation = await this.recommendations.calculateForFarmer(farmer.id);
    const recMap = new Map<string, number>(
      recommendation.recommendations.map(r => [r.fertilizerType, r.recommendedQtl])
    );

    // Normalize lines with agronomic recommendations if not provided or 0
    const normalizedLines = (dto.lines || []).map(l => {
      const rec = l.recommendedQtl && Number(l.recommendedQtl) > 0
        ? Number(l.recommendedQtl)
        : recMap.get(l.fertilizerType) ?? 0;
      return {
        fertilizerType: l.fertilizerType,
        requestedQtl: roundTo(Number(l.requestedQtl) || 0, 2),
        recommendedQtl: roundTo(rec, 2)
      };
    });

    // Evaluate Quality Flags
    const evalResult = await this.qualityFlags.evaluate({
      farmer,
      seasonId: season.id,
      lines: normalizedLines,
      farms
    });

    const totalRequested = roundTo(normalizedLines.reduce((sum, l) => sum + l.requestedQtl, 0), 2);
    const totalRecommended = roundTo(normalizedLines.reduce((sum, l) => sum + l.recommendedQtl, 0), 2);
    const status = (dto.status as DemandSubmissionStatus) || 'DRAFT';

    const saved = await this.ds.transaction(async m => {
      let submission = await m.getRepository(DemandSubmission).findOne({
        where: { farmerId: farmer.id, seasonId: season.id }
      });

      const now = new Date();
      if (submission) {
        submission.status = status;
        submission.notes = dto.notes !== undefined ? dto.notes : submission.notes;
        submission.totalRequestedQtl = totalRequested;
        submission.totalRecommendedQtl = totalRecommended;
        submission.qualityFlags = evalResult.submissionFlags;
        if (status === 'SUBMITTED' && !submission.submittedAt) {
          submission.submittedAt = now;
          submission.submittedBy = user.id;
        }
        await m.getRepository(DemandSubmission).save(submission);
        // Replace lines
        await m.getRepository(DemandLine).delete({ submissionId: submission.id });
      } else {
        const yearPart = season.year || 2026;
        const farmerSuffix = farmer.id.replace(/^FARM-\d{4}-/, '');
        const id = `SUB-${yearPart}-${farmerSuffix}`;

        submission = m.getRepository(DemandSubmission).create({
          id,
          farmerId: farmer.id,
          seasonId: season.id,
          adminUnitId: farmer.adminUnitId,
          status,
          qualityFlags: evalResult.submissionFlags,
          notes: dto.notes || null,
          totalRequestedQtl: totalRequested,
          totalRecommendedQtl: totalRecommended,
          totalApprovedQtl: null,
          submittedAt: status === 'SUBMITTED' ? now : null,
          submittedBy: status === 'SUBMITTED' ? user.id : null
        });
        await m.getRepository(DemandSubmission).save(submission);
      }

      // Insert lines
      const lineEntities = normalizedLines.map(l => {
        const lineId = `${submission!.id}-${l.fertilizerType}`;
        const flags = evalResult.lineFlags[l.fertilizerType] || [];
        return m.getRepository(DemandLine).create({
          id: lineId,
          submissionId: submission!.id,
          fertilizerType: l.fertilizerType,
          requestedQtl: l.requestedQtl,
          recommendedQtl: l.recommendedQtl,
          approvedQtl: null,
          qualityFlags: flags
        });
      });

      await m.getRepository(DemandLine).save(lineEntities);

      // Keep farmer_demands in sync for farmer profile views and dashboard anomaly queries
      try {
        const fdRepo = m.getRepository(FarmerDemand);
        if (typeof fdRepo.delete === 'function') {
          await fdRepo.delete({ farmerId: farmer.id });
          const fdEntities = normalizedLines.map(l => {
            const lineStatus = evalResult.lineFlags[l.fertilizerType]?.length > 0 ? 'FLAGGED_ANOMALY' : 'PENDING_REVIEW';
            return fdRepo.create({
              farmerId: farmer.id,
              type: l.fertilizerType === 'NPS_B' ? 'NPSB' : l.fertilizerType,
              requestedQtl: l.requestedQtl,
              recommendedQtl: l.recommendedQtl,
              approvedQtl: null,
              status: lineStatus,
              reviewComment: null
            });
          });
          await fdRepo.save(fdEntities);
        }
      } catch (err: any) {
        this.logger.warn(`Failed to sync farmer_demands: ${err?.message}`);
      }

      if (status === 'SUBMITTED') {
        await this.handleSubmissionWorkflow(submission!, farmer, m, user);
      }

      return submission!;
    });

    return this.get(user, saved.id);
  }

  /**
   * Update an existing demand submission.
   */
  async update(user: AuthUser, id: string, dto: UpdateDemandSubmissionDto): Promise<DemandSubmissionResponseDto> {
    const sub = await this.submissionsRepo.findOne({ where: { id } });
    if (!sub) throw Errors.notFound('DemandSubmission');

    const farmer = await this.farmersRepo.findOne({ where: { id: sub.farmerId, deleted: false } });
    if (!farmer) throw Errors.notFound('Farmer');

    const unitRef = await this.adminUnits.unitRef(sub.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'demand submission');

    await this.ds.transaction(async m => {
      if (dto.notes !== undefined) sub.notes = dto.notes;
      if (dto.status !== undefined) {
        sub.status = dto.status as DemandSubmissionStatus;
        if (sub.status === 'SUBMITTED' && !sub.submittedAt) {
          sub.submittedAt = new Date();
          sub.submittedBy = user.id;
        }
      }

      if (dto.lines) {
        const farms = await this.farmsRepo.find({ where: { farmerId: farmer.id, active: true } });
        const recommendation = await this.recommendations.calculateForFarmer(farmer.id);
        const recMap = new Map<string, number>(
          recommendation.recommendations.map(r => [r.fertilizerType, r.recommendedQtl])
        );

        const normalizedLines = dto.lines.map(l => {
          const rec = l.recommendedQtl && Number(l.recommendedQtl) > 0
            ? Number(l.recommendedQtl)
            : recMap.get(l.fertilizerType) ?? 0;
          return {
            fertilizerType: l.fertilizerType,
            requestedQtl: roundTo(Number(l.requestedQtl) || 0, 2),
            recommendedQtl: roundTo(rec, 2)
          };
        });

        const evalResult = await this.qualityFlags.evaluate({
          farmer,
          seasonId: sub.seasonId,
          lines: normalizedLines,
          farms
        });

        sub.totalRequestedQtl = roundTo(normalizedLines.reduce((s, l) => s + l.requestedQtl, 0), 2);
        sub.totalRecommendedQtl = roundTo(normalizedLines.reduce((s, l) => s + l.recommendedQtl, 0), 2);
        sub.qualityFlags = evalResult.submissionFlags;

        await m.getRepository(DemandLine).delete({ submissionId: sub.id });
        const lines = normalizedLines.map(l =>
          m.getRepository(DemandLine).create({
            id: `${sub.id}-${l.fertilizerType}`,
            submissionId: sub.id,
            fertilizerType: l.fertilizerType,
            requestedQtl: l.requestedQtl,
            recommendedQtl: l.recommendedQtl,
            approvedQtl: null,
            qualityFlags: evalResult.lineFlags[l.fertilizerType] || []
          })
        );
        await m.getRepository(DemandLine).save(lines);

        // Keep farmer_demands in sync for farmer profile views and dashboard anomaly queries
        try {
          const fdRepo = m.getRepository(FarmerDemand);
          if (typeof fdRepo.delete === 'function') {
            await fdRepo.delete({ farmerId: farmer.id });
            const fdEntities = normalizedLines.map(l => {
              const lineStatus = evalResult.lineFlags[l.fertilizerType]?.length > 0 ? 'FLAGGED_ANOMALY' : 'PENDING_REVIEW';
              return fdRepo.create({
                farmerId: farmer.id,
                type: l.fertilizerType === 'NPS_B' ? 'NPSB' : l.fertilizerType,
                requestedQtl: l.requestedQtl,
                recommendedQtl: l.recommendedQtl,
                approvedQtl: null,
                status: lineStatus,
                reviewComment: null
              });
            });
            await fdRepo.save(fdEntities);
          }
        } catch (err: any) {
          this.logger.warn(`Failed to sync farmer_demands on update: ${err?.message}`);
        }
      }

      if (sub.status === 'SUBMITTED') {
        await this.handleSubmissionWorkflow(sub, farmer, m, user);
      }

      await m.getRepository(DemandSubmission).save(sub);
    });

    return this.get(user, id);
  }

  private async handleSubmissionWorkflow(
    submission: DemandSubmission,
    farmer: Farmer,
    m: EntityManager,
    user: AuthUser
  ): Promise<void> {
    try {
      await this.workflow.createCase(
        {
          caseType: 'FARMER_DEMAND_REVIEW',
          targetId: submission.id,
          unitId: farmer.adminUnitId,
          seasonId: submission.seasonId
        },
        m,
        user
      );
    } catch (err: any) {
      if (err?.status !== 409) {
        this.logger.warn(`Failed to open workflow case for submission ${submission.id}: ${err.message}`);
      }
    }

    await this.events.publish(
      new DemandSubmittedEvent(
        submission.id,
        farmer.id,
        submission.seasonId,
        farmer.adminUnitId,
        submission.totalRequestedQtl ? Number(submission.totalRequestedQtl) : 0,
        user?.id,
        submission.submittedAt
      ),
      m
    );

    await this.outbox.enqueue(
      {
        channel: 'EMAIL',
        payload: {
          type: 'DEMAND_SUBMISSION',
          submissionId: submission.id,
          farmerId: farmer.id,
          seasonId: submission.seasonId,
          adminUnitId: farmer.adminUnitId,
          totalRequestedQtl: submission.totalRequestedQtl,
          message: `Demand submission ${submission.id} for farmer ${farmer.name} has been submitted for Kebele review.`
        },
        dedupeKey: `DEMAND_SUBMITTED_${submission.id}`
      },
      m
    );
  }

  /**
   * Retrieve multi-season demand history for a farmer.
   */
  async getHistoryByFarmer(user: AuthUser, farmerId: string): Promise<DemandSubmissionResponseDto[]> {
    const farmer = await this.farmersRepo.findOne({ where: { id: farmerId, deleted: false } });
    if (!farmer) throw Errors.notFound('Farmer');

    const unitRef = await this.adminUnits.unitRef(farmer.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'farmer demand history');

    const submissions = await this.submissionsRepo.find({
      where: { farmerId },
      relations: ['lines', 'farmer', 'season'],
      order: { createdAt: 'DESC' }
    });

    return Promise.all(submissions.map(s => this.toResponse(s)));
  }

  /**
   * Clone a submission from the farmer's most recent prior season.
   */
  async cloneFromPreviousSeason(user: AuthUser, dto: CloneDemandSubmissionDto): Promise<DemandSubmissionResponseDto> {
    const farmer = await this.farmersRepo.findOne({ where: { id: dto.farmerId, deleted: false } });
    if (!farmer) throw Errors.notFound('Farmer');

    const unitRef = await this.adminUnits.unitRef(farmer.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'clone demand submission');

    let targetSeason: Season | null = null;
    if (dto.targetSeasonId) {
      targetSeason = await this.seasonsRepo.findOne({
        where: [{ id: dto.targetSeasonId }, { name: dto.targetSeasonId }]
      });
      if (!targetSeason) throw Errors.badRequest(`Target season "${dto.targetSeasonId}" not found`);
    } else {
      targetSeason = await this.seasons.current();
      if (!targetSeason) throw Errors.badRequest('No active agricultural season found');
    }

    // Find the most recent prior season submission
    const previous = await this.submissionsRepo
      .createQueryBuilder('ds')
      .leftJoinAndSelect('ds.lines', 'dsl')
      .leftJoinAndSelect('ds.season', 's')
      .where('ds.farmer_id = :farmerId', { farmerId: farmer.id })
      .andWhere('ds.season_id != :targetSeasonId', { targetSeasonId: targetSeason.id })
      .orderBy('ds.created_at', 'DESC')
      .getOne();

    if (!previous || !previous.lines || previous.lines.length === 0) {
      throw Errors.notFound(`No prior season demand submission found for farmer ${dto.farmerId}`);
    }

    // Map lines: use approvedQtl if present, otherwise requestedQtl
    const clonedLines: CreateDemandLineDto[] = previous.lines.map(line => ({
      fertilizerType: line.fertilizerType,
      requestedQtl: line.approvedQtl != null && Number(line.approvedQtl) > 0
        ? Number(line.approvedQtl)
        : Number(line.requestedQtl),
      recommendedQtl: 0
    }));

    return this.createOrUpdate(user, {
      farmerId: dto.farmerId,
      seasonId: targetSeason.id,
      status: 'DRAFT',
      notes: `Cloned from previous season (${previous.season?.name || previous.seasonId})`,
      lines: clonedLines
    });
  }

  /**
   * Review a seasonal demand submission (REQ-1.1-007):
   * Supports full or partial line-level approval, revision requests, or rejections.
   * Requires electronic signature PIN on approval.
   */
  async review(user: AuthUser, id: string, dto: ReviewDemandSubmissionDto): Promise<DemandSubmissionResponseDto> {
    const sub = await this.submissionsRepo.findOne({
      where: { id },
      relations: ['lines', 'farmer', 'season']
    });

    if (!sub) throw Errors.notFound('DemandSubmission');

    const unitRef = await this.adminUnits.unitRef(sub.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'review demand submission');

    if (sub.status !== 'SUBMITTED' && sub.status !== 'REVISION_REQUESTED') {
      throw Errors.badRequest(`Cannot review submission in status "${sub.status}"`);
    }

    if ((dto.action === 'REJECT' || dto.action === 'REQUEST_REVISION') && (!dto.comments || !dto.comments.trim())) {
      throw Errors.badRequest('Comments are required when requesting revisions or rejecting a demand submission');
    }

    const reviewedAt = new Date();

    const saved = await this.ds.transaction(async m => {
      let signatureResult: { id: string } | null = null;

      // 1. Electronic signature with PIN check when approving
      if (dto.action === 'APPROVE') {
        if (!dto.pin) {
          throw Errors.badRequest('Approval requires an electronic signature PIN');
        }
        signatureResult = await this.signatures.sign(
          user,
          { pin: dto.pin },
          'DEMAND_SUBMISSION',
          sub.id,
          {
            submissionId: sub.id,
            farmerId: sub.farmerId,
            action: dto.action,
            lines: dto.lines ?? sub.lines.map(l => ({ fertilizerType: l.fertilizerType, approvedQtl: l.requestedQtl })),
            comments: dto.comments ?? null
          },
          m
        );
      }

      // 2. Process line-level approved quantities
      const lineMap = new Map((dto.lines || []).map(l => [l.fertilizerType, l]));
      let totalApproved = 0;

      for (const line of sub.lines) {
        const dtoLine = lineMap.get(line.fertilizerType);

        if (dto.action === 'APPROVE') {
          // If a specific approved quantity was sent, use it; otherwise default to requested quantity
          const approved = dtoLine && dtoLine.approvedQtl !== undefined
            ? roundTo(Number(dtoLine.approvedQtl), 2)
            : Number(line.requestedQtl);
          line.approvedQtl = approved;
          totalApproved += approved;
        } else if (dto.action === 'REJECT') {
          line.approvedQtl = 0;
        } else if (dto.action === 'REQUEST_REVISION') {
          line.approvedQtl = null;
        }

        await m.getRepository(DemandLine).save(line);
      }

      // 3. Update Submission status and totals
      if (dto.action === 'APPROVE') {
        sub.status = 'KEBELE_APPROVED';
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

      // 4. Synchronize legacy farmer_demands so profile & dashboard views stay 100% updated
      try {
        const fdRepo = m.getRepository(FarmerDemand);
        if (typeof fdRepo.save === 'function') {
          for (const line of sub.lines) {
            const legacyType = line.fertilizerType === 'NPS_B' ? 'NPSB' : line.fertilizerType;
            const existingFd = await fdRepo.findOne({
              where: { farmerId: sub.farmerId, type: legacyType }
            });
            const lineStatus = dto.action === 'APPROVE' ? 'APPROVED' : (dto.action === 'REJECT' ? 'REJECTED' : 'REVISION_REQUESTED');
            if (existingFd) {
              existingFd.approvedQtl = line.approvedQtl;
              existingFd.status = lineStatus;
              existingFd.reviewComment = dto.comments || null;
              await fdRepo.save(existingFd);
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to sync review status to farmer_demands: ${err?.message}`);
      }

      // 5. Advance Workflow Case if open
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

      // 6. Record Audit Trail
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
          lines: sub.lines.map(l => ({ fertilizerType: l.fertilizerType, requestedQtl: l.requestedQtl, approvedQtl: l.approvedQtl }))
        },
        { unitId: sub.adminUnitId },
        m
      );

      // 7. Enqueue notification & publish domain event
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

      // Direct DA notification (in-app & email)
      const farmerName = sub.farmer ? `${sub.farmer.firstName} ${sub.farmer.lastName}` : sub.farmerId;
      const actionTitle =
        dto.action === 'APPROVE'
          ? `Demand for ${farmerName} approved by Kebele`
          : dto.action === 'REQUEST_REVISION'
          ? `Revision requested for ${farmerName}`
          : `Demand for ${farmerName} rejected`;
      const actionMsg =
        dto.action === 'APPROVE'
          ? `Demand submission ${sub.id} approved (${sub.totalApprovedQtl ?? 0} qtl).`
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

  /**
   * Bulk review up to 100 seasonal demand submissions atomically with an electronic signature (REQ-1.1-007).
   */
  async bulkReview(user: AuthUser, dto: BulkReviewDemandDto): Promise<BulkReviewResponseDto> {
    if (!dto.submissionIds || dto.submissionIds.length === 0) {
      throw Errors.badRequest('At least one submission ID must be provided');
    }
    if (dto.submissionIds.length > 100) {
      throw Errors.badRequest('Bulk review is capped at a maximum of 100 submissions per batch (REQ-1.1-007)');
    }

    // Verify target admin unit and user scope
    const targetUnit = await this.adminUnits.byId(dto.targetAdminUnitId);
    if (!targetUnit) throw Errors.notFound('Administrative unit');
    const unitRef = await this.adminUnits.unitRef(targetUnit);
    if (unitRef) assertInScope(user, unitRef, 'bulk review demand submissions');

    // Verify season
    const season = await this.seasonsRepo.findOne({
      where: [{ id: dto.targetSeasonId }, { name: dto.targetSeasonId }]
    });
    if (!season) throw Errors.badRequest(`Target agricultural season "${dto.targetSeasonId}" not found`);

    // Verify mandatory comment on rejection or revision
    if ((dto.action === 'REJECT' || dto.action === 'REQUEST_REVISION') && !dto.commonComments?.trim()) {
      throw Errors.badRequest('Review comments are mandatory when rejecting or requesting revisions');
    }

    const batchId = shortId('BATCH-REV');
    const reviewedAt = new Date();

    return this.ds.transaction(async m => {
      // 1. Electronic signature with PIN verification when action is APPROVE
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
            batchId,
            action: dto.action,
            count: dto.submissionIds.length,
            submissionIds: dto.submissionIds,
            seasonId: season.id,
            adminUnitId: targetUnit.id,
            comments: dto.commonComments ?? null
          },
          m
        );
      }

      // 2. Fetch all target submissions
      const submissions = await m.getRepository(DemandSubmission).find({
        where: { id: In(dto.submissionIds) },
        relations: ['lines', 'farmer', 'season']
      });

      if (submissions.length !== dto.submissionIds.length) {
        const foundIds = new Set(submissions.map(s => s.id));
        const missing = dto.submissionIds.filter(id => !foundIds.has(id));
        throw Errors.badRequest(`Submissions not found: ${missing.join(', ')}`);
      }

      // Validate all submissions belong to the targeted season and admin unit
      for (const sub of submissions) {
        if (sub.seasonId !== season.id) {
          throw Errors.badRequest(`Submission ${sub.id} does not belong to target season ${season.id}`);
        }
        if (sub.adminUnitId !== targetUnit.id) {
          throw Errors.badRequest(`Submission ${sub.id} belongs to admin unit ${sub.adminUnitId}, not target unit ${targetUnit.id}`);
        }
      }

      const results: BulkReviewItemResultDto[] = [];
      const fdRepo = m.getRepository(FarmerDemand);

      for (const sub of submissions) {
        let totalApproved = 0;
        for (const line of sub.lines) {
          if (dto.action === 'APPROVE') {
            line.approvedQtl = Number(line.requestedQtl);
            totalApproved += line.approvedQtl;
          } else if (dto.action === 'REJECT') {
            line.approvedQtl = 0;
          } else if (dto.action === 'REQUEST_REVISION') {
            line.approvedQtl = null;
          }
          await m.getRepository(DemandLine).save(line);
        }

        if (dto.action === 'APPROVE') {
          sub.status = 'KEBELE_APPROVED';
          sub.totalApprovedQtl = roundTo(totalApproved, 2);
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

        // Sync legacy farmer_demands
        try {
          if (typeof fdRepo.save === 'function') {
            for (const line of sub.lines) {
              const legacyType = line.fertilizerType === 'NPS_B' ? 'NPSB' : line.fertilizerType;
              const existingFd = await fdRepo.findOne({
                where: { farmerId: sub.farmerId, type: legacyType }
              });
              const lineStatus = dto.action === 'APPROVE' ? 'APPROVED' : (dto.action === 'REJECT' ? 'REJECTED' : 'REVISION_REQUESTED');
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

        // Advance workflow case if present
        try {
          const wfCase = await m.getRepository(WorkflowCase).findOne({
            where: { entityType: 'DEMAND_SUBMISSION', entityId: sub.id, closedAt: IsNull() }
          });
          if (wfCase) {
            await this.workflow.act(
              user,
              wfCase.id,
              dto.action,
              { comments: dto.commonComments, pin: dto.pin },
              {},
              m
            );
          }
        } catch (err: any) {
          this.logger.warn(`Workflow act for submission ${sub.id}: ${err?.message}`);
        }

        // Record audit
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

        // Domain event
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

        // Outbox notification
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
        action: dto.action,
        totalCount: submissions.length,
        successfulCount: results.filter(r => r.success).length,
        failedCount: results.filter(r => !r.success).length,
        signatureId: signatureResult?.id,
        results
      };
    });
  }

  /**
   * Get Kebele demand review KPI metrics (pending, approved, SLA, anomaly breakdown) (REQ-1.1-007).
   */
  async getKebeleMetrics(user: AuthUser, query: KebeleDemandMetricsQueryDto): Promise<KebeleDemandMetricsDto> {
    const adminUnitId = query.adminUnitId || user.adminUnitId;
    if (!adminUnitId) {
      throw Errors.badRequest('Administrative unit ID is required');
    }

    const unit = await this.adminUnits.byId(adminUnitId);
    if (!unit) throw Errors.notFound('Administrative unit');
    const unitRef = await this.adminUnits.unitRef(unit);
    if (unitRef) assertInScope(user, unitRef, 'kebele demand metrics');

    let season: Season | null = null;
    if (query.seasonId) {
      season = await this.seasonsRepo.findOne({
        where: [{ id: query.seasonId }, { name: query.seasonId }]
      });
      if (!season) throw Errors.notFound('Season');
    } else {
      season = await this.seasons.current();
      if (!season) throw Errors.notFound('Active Season');
    }

    const submissions = await this.submissionsRepo.find({
      where: { adminUnitId: unit.id, seasonId: season.id },
      relations: ['lines']
    });

    const totalSubmissions = submissions.length;
    let pendingCount = 0;
    let approvedCount = 0;
    let revisionCount = 0;
    let rejectedCount = 0;
    let totalRequestedQtl = 0;
    let totalApprovedQtl = 0;
    let anomalyCount = 0;

    const approvalDurationsHours: number[] = [];

    for (const sub of submissions) {
      totalRequestedQtl += Number(sub.totalRequestedQtl || 0);
      if (sub.totalApprovedQtl !== null && sub.totalApprovedQtl !== undefined) {
        totalApprovedQtl += Number(sub.totalApprovedQtl);
      }

      if (sub.status === 'SUBMITTED' || sub.status === 'DRAFT') {
        pendingCount++;
      } else if (sub.status === 'KEBELE_APPROVED') {
        approvedCount++;
      } else if (sub.status === 'REVISION_REQUESTED') {
        revisionCount++;
      } else if (sub.status === 'REJECTED') {
        rejectedCount++;
      }

      // Check SLA approval duration for decided items
      if (sub.status === 'KEBELE_APPROVED' || sub.status === 'REJECTED') {
        const start = sub.submittedAt ? new Date(sub.submittedAt).getTime() : new Date(sub.createdAt).getTime();
        const end = new Date(sub.updatedAt).getTime();
        const diffHours = (end - start) / (1000 * 60 * 60);
        if (diffHours >= 0) {
          approvalDurationsHours.push(diffHours);
        }
      }

      // Anomaly detection: quality flags or lines exceeding recommended ceiling (> 15%)
      const hasFlags = (sub.qualityFlags && sub.qualityFlags.length > 0);
      const hasExceedingLine = (sub.lines || []).some(
        l => Number(l.recommendedQtl) > 0 && Number(l.requestedQtl) > Number(l.recommendedQtl) * 1.15
      );
      if (hasFlags || hasExceedingLine) {
        anomalyCount++;
      }
    }

    const approvalRatePct = totalSubmissions > 0
      ? roundTo((approvedCount / totalSubmissions) * 100, 1)
      : 0;

    const avgTimeToApprovalHours = approvalDurationsHours.length > 0
      ? roundTo(approvalDurationsHours.reduce((s, h) => s + h, 0) / approvalDurationsHours.length, 1)
      : 0;

    return {
      adminUnitId: unit.id,
      adminUnitName: unit.name,
      seasonId: season.id,
      seasonCode: season.id,
      pendingCount,
      approvedCount,
      revisionCount,
      rejectedCount,
      totalSubmissions,
      approvalRatePct,
      avgTimeToApprovalHours,
      anomalyCount,
      totalRequestedQtl: roundTo(totalRequestedQtl, 2),
      totalApprovedQtl: roundTo(totalApprovedQtl, 2)
    };
  }

  /**
   * Find submissions by farmer.
   */
  async findByFarmer(farmerId: string): Promise<DemandSubmission[]> {
    return this.submissionsRepo.find({
      where: { farmerId },
      relations: ['lines', 'season'],
      order: { createdAt: 'DESC' }
    });
  }

  private async toResponse(sub: DemandSubmission): Promise<DemandSubmissionResponseDto> {
    let farmSizeHa = 0;
    const farms = await this.farmsRepo.find({ where: { farmerId: sub.farmerId, active: true } });
    if (farms.length > 0) {
      farmSizeHa = roundTo(farms.reduce((s, f) => s + Number(f.sizeHa || 0), 0), 2);
    }

    const lines: DemandLineResponseDto[] = (sub.lines || []).map(l => ({
      id: l.id,
      submissionId: l.submissionId,
      fertilizerType: l.fertilizerType,
      requestedQtl: Number(l.requestedQtl),
      recommendedQtl: Number(l.recommendedQtl),
      approvedQtl: l.approvedQtl !== null && l.approvedQtl !== undefined ? Number(l.approvedQtl) : null,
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
