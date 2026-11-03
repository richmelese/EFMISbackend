import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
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
import { AuditService } from '../audit/audit.service';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { Season } from '../seasons/entities/season.entity';
import { DemandSubmission, DemandSubmissionStatus, submissionId } from './entities/demand-submission.entity';
import { DemandLine } from './entities/demand-line.entity';
import { CreateDemandLineDto, CreateDemandSubmissionDto } from './dto/create-demand-submission.dto';
import { UpdateDemandSubmissionDto } from './dto/update-demand-submission.dto';
import { CloneDemandSubmissionDto } from './dto/clone-demand-submission.dto';
import {
  DemandSubmissionResponseDto,
  DemandLineResponseDto,
  ListDemandSubmissionsQueryDto
} from './dto/demand-submission-response.dto';
import { RecommendationService } from './recommendation.service';
import { QualityFlagsService } from './quality-flags.service';
import { AgronomicRecommendationDto } from './dto/recommendation-response.dto';
import { DemandSubmittedEvent } from './events/demand-submitted.event';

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
          PARTIALLY_APPROVED: 'PARTIALLY_APPROVED',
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
        this.assertChangeable(submission);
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
      } else {
        const id = submissionId(season.id, farmer.id);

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

      const allLines = await this.replaceLines(submission.id, normalizedLines, evalResult.lineFlags, m);
      this.setTotals(submission, allLines);
      await m.getRepository(DemandSubmission).save(submission);

      // farmer_demands holds the current season's lines (kebele review, totals, profile); other seasons leave it alone
      await this.syncCurrentDemand(farmer.id, season.id, allLines, evalResult.lineFlags, m);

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

    this.assertChangeable(sub);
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

        sub.qualityFlags = evalResult.submissionFlags;
        const allLines = await this.replaceLines(sub.id, normalizedLines, evalResult.lineFlags, m);
        this.setTotals(sub, allLines);

        // farmer_demands holds the current season's lines (kebele review, totals, profile); other seasons leave it alone
        await this.syncCurrentDemand(farmer.id, sub.seasonId, allLines, evalResult.lineFlags, m);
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
      // a request coming back from revision moves its open case back to review; otherwise a case is opened
      const open = await m.getRepository(WorkflowCase).findOne({
        where: { entityType: 'DEMAND_SUBMISSION', entityId: submission.id, closedAt: IsNull() }
      });
      if (open && ['REVISION_REQUESTED', 'PARTIALLY_APPROVED'].includes(open.status)) {
        await this.workflow.act(user, open.id, 'REVISE', {}, {}, m);
      } else await this.workflow.createCase(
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
   * Keep farmer_demands (one row per fertilizer type) equal to the farmer's request for the current season. A request
   * for another season (a draft cloned ahead, an old season) does not touch it.
   */
  private async syncCurrentDemand(
    farmerId: string,
    seasonId: string,
    lines: Array<{ fertilizerType: string; requestedQtl: number; recommendedQtl: number; approvedQtl?: number | null }>,
    lineFlags: Record<string, unknown[] | undefined>,
    m: EntityManager
  ): Promise<void> {
    const season = await m.getRepository(Season).findOne({ where: { id: seasonId } });
    if (!season?.isCurrent) return;
    const fdRepo = m.getRepository(FarmerDemand);
    await fdRepo.delete({ farmerId });
    if (!lines.length) return;
    await fdRepo.save(
      lines.map(l =>
        fdRepo.create({
          farmerId,
          type: l.fertilizerType === 'NPS_B' ? 'NPSB' : l.fertilizerType,
          requestedQtl: l.requestedQtl,
          recommendedQtl: l.recommendedQtl,
          approvedQtl: l.approvedQtl ?? null,
          status: lineFlags[l.fertilizerType]?.length ? 'FLAGGED_ANOMALY' : 'PENDING_REVIEW',
          reviewComment: null
        })
      )
    );
  }

  /** A request the kebele approved is final: the DA can no longer change it. */
  private assertChangeable(sub: DemandSubmission): void {
    if (sub.status === 'KEBELE_APPROVED') {
      throw Errors.conflict('This request is already approved by the kebele and can no longer be changed');
    }
  }

  /**
   * Replace a request's lines, except lines the kebele already approved (partial approval): those stay as they are
   * and a new value for them is ignored. Returns every line of the request afterwards.
   */
  private async replaceLines(
    subId: string,
    lines: Array<{ fertilizerType: string; requestedQtl: number; recommendedQtl: number }>,
    lineFlags: Record<string, any[] | undefined>,
    m: EntityManager
  ): Promise<Array<{ fertilizerType: string; requestedQtl: number; recommendedQtl: number; approvedQtl: number | null }>> {
    const repo = m.getRepository(DemandLine);
    const locked = await repo.find({ where: { submissionId: subId, status: 'APPROVED' } });
    const lockedTypes = locked.map(l => l.fertilizerType);
    await repo.delete(lockedTypes.length ? { submissionId: subId, fertilizerType: Not(In(lockedTypes)) } : { submissionId: subId });
    const fresh = lines.filter(l => !lockedTypes.includes(l.fertilizerType));
    await repo.save(
      fresh.map(l =>
        repo.create({
          id: `${subId}-${l.fertilizerType}`,
          submissionId: subId,
          fertilizerType: l.fertilizerType,
          requestedQtl: l.requestedQtl,
          recommendedQtl: l.recommendedQtl,
          approvedQtl: null,
          status: null,
          reviewComment: null,
          qualityFlags: lineFlags[l.fertilizerType] || []
        })
      )
    );
    return [
      ...locked.map(l => ({
        fertilizerType: l.fertilizerType, requestedQtl: Number(l.requestedQtl), recommendedQtl: Number(l.recommendedQtl), approvedQtl: Number(l.approvedQtl)
      })),
      ...fresh.map(l => ({ ...l, approvedQtl: null }))
    ];
  }

  private setTotals(sub: DemandSubmission, lines: Array<{ requestedQtl: number; recommendedQtl: number; approvedQtl: number | null }>): void {
    sub.totalRequestedQtl = roundTo(lines.reduce((s, l) => s + l.requestedQtl, 0), 2);
    sub.totalRecommendedQtl = roundTo(lines.reduce((s, l) => s + l.recommendedQtl, 0), 2);
    const approved = lines.filter(l => l.approvedQtl !== null);
    sub.totalApprovedQtl = approved.length ? roundTo(approved.reduce((s, l) => s + (l.approvedQtl ?? 0), 0), 2) : null;
  }

  /** Delete a draft request (never submitted); a submitted request goes through review instead. */
  async deleteDraft(user: AuthUser, id: string): Promise<{ deleted: true; id: string }> {
    const sub = await this.submissionsRepo.findOne({ where: { id }, relations: ['farmer'] });
    if (!sub) throw Errors.notFound('Demand submission');
    const unitRef = await this.adminUnits.unitRef(sub.adminUnitId);
    if (unitRef) assertInScope(user, unitRef, 'delete demand submission');
    if (sub.status !== 'DRAFT') throw Errors.conflict('Only a draft request can be deleted');
    await this.ds.transaction(async m => {
      await m.getRepository(DemandLine).delete({ submissionId: sub.id });
      await m.getRepository(DemandSubmission).delete({ id: sub.id });
      await this.syncCurrentDemand(sub.farmerId, sub.seasonId, [], {}, m);
      await this.audit.record(user, 'DEMAND_DRAFT_DELETED', sub.farmerId, { submissionId: sub.id, seasonId: sub.seasonId }, { unitId: sub.adminUnitId }, m);
    });
    return { deleted: true, id: sub.id };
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
