import { Injectable } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";
import {
  QuotaAdjustmentRequest,
  QuotaAllocation,
  QuotaLetter,
  QuotaMeeting,
  MeetingPoll,
  QuotaRun,
} from "./entities/quota.entities";
import { DemandDocument } from "../national/entities/demand-document.entities";
import { DemandTotal } from "../aggregation/entities/demand-total.entity";
import { NsisSoilProfile } from "../admin-units/entities/nsis-soil-profile.entity";
import { Region } from "../admin-units/entities/region.entity";
import { seasonFromName } from "../seasons/season-calendar";
import { RULES } from "../../common/constants/rules";
import { DEFAULT_SHARE, shareFromAmounts, shareFromDemand, splitDelta, splitTotal } from "./product-split";
import { AuthUser, RequestContext } from "../../common/types/auth-user";
import { Errors } from "../../common/utils/errors";
import {
  fmtMT,
  nowStamp,
  round,
  shortId,
  stamp,
} from "../../common/utils/helpers";
import {
  assertInScope,
  assertUnitVisible,
  isNational,
  unitVisible,
} from "../../common/utils/scope";
import { AuditService } from "../audit/audit.service";
import { SignaturesService } from "../signatures/signatures.service";
import { NotificationsService } from "../notifications/notifications.service";
import { SettingsService } from "../settings/settings.service";
import { HierarchyService } from "../admin-units/hierarchy.service";
import { AggregationService } from "../aggregation/aggregation.service";
import { CommentsService } from "../comments/comments.service";
import { LiveKitService } from "../livekit/livekit.service";
import { User } from "../users/entities/user.entity";
import {
  QuotaEngineService,
  QuotaRegionInput,
  QuotaWeights,
} from "./quota-engine.service";
import {
  AdjustmentDecisionDto,
  AppealDto,
  ConcludeQuotaMeetingDto,
  CreateMeetingPollDto,
  UpdateMeetingPollDto,
  VoteMeetingPollDto,
  CreateAdjustmentRequestDto,
  CreateQuotaMeetingDto,
  CreateQuotaRunDto,
  ToggleAttendeeAttendanceDto,
  UpdateQuotaMeetingDto,
  UpdateQuotaWeightsDto,
} from "./dto/quota.dto";

const MEETING_STAKEHOLDER_ROLES = ["MOA", "REGIONAL_BUREAU_HEAD", "REGIONAL_EXPERT", "EABC", "FTWG", "ATI", "ADMIN"];
const cleanInvitees = (v: unknown): Array<Record<string, unknown>> =>
  Array.isArray(v)
    ? v.filter((i): i is Record<string, unknown> => !!i && typeof i === "object" && typeof (i as any).name === "string")
    : [];

const PENDING_REQUEST = ["SUBMITTED", "UNDER_REVIEW", "APPEALED"];

@Injectable()
export class QuotaRunsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(QuotaRun) private readonly runs: Repository<QuotaRun>,
    @InjectRepository(QuotaAdjustmentRequest)
    private readonly requests: Repository<QuotaAdjustmentRequest>,
    @InjectRepository(Region) private readonly regions: Repository<Region>,
    @InjectRepository(DemandTotal)
    private readonly demandTotals: Repository<DemandTotal>,
    @InjectRepository(NsisSoilProfile)
    private readonly soilProfiles: Repository<NsisSoilProfile>,
    @InjectRepository(DemandDocument)
    private readonly demandDocs: Repository<DemandDocument>,
    @InjectRepository(QuotaMeeting)
    private readonly meetings: Repository<QuotaMeeting>,
    private readonly engine: QuotaEngineService,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly hierarchy: HierarchyService,
    private readonly aggregation: AggregationService,
    private readonly comments: CommentsService,
    private readonly livekit: LiveKitService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  getWeights(): Promise<QuotaWeights> {
    return this.settings.get<QuotaWeights>(
      "quotaWeights",
      RULES.defaultQuotaWeights,
    );
  }

  async updateWeights(
    user: AuthUser,
    dto: UpdateQuotaWeightsDto,
    ctx: RequestContext,
  ) {
    const w: QuotaWeights = {
      historical: dto.historical,
      soilIndex: dto.soilIndex,
      arrearsPenalty: dto.arrearsPenalty,
    };
    this.engine.validateWeights(w);
    return this.ds.transaction(async (m) => {
      const old = await this.settings.get("quotaWeights", null, m);
      await this.settings.set("quotaWeights", w, user.name, m);
      await this.audit.record(
        user,
        "QUOTA_ALGORITHM_PARAMETERS_CHANGED",
        this.engine.algorithmVersion,
        { old, new: w, reason: dto.justification },
        ctx,
        m,
      );
      return w;
    });
  }

  async buildRegionInputs(seasonCode?: string): Promise<QuotaRegionInput[]> {
    const season = seasonCode || (await this.settings.currentSeason());
    const demandSeasonId = seasonFromName(season)?.id || season;
    const regs = await this.regions.find({ order: { sort: "ASC" } });
    const totals = await this.demandTotals.find({
      where: { seasonId: demandSeasonId, stage: "REGION_APPROVED" },
    });
    const soils = await this.soilProfiles.find();
    const soilMap = new Map<string, NsisSoilProfile>(
      soils.map((s) => [s.regionId, s]),
    );

    return regs.map((r) => {
      const regTotals = totals.filter((t) => t.unitId === r.id);
      const allRow = regTotals.find((t) => t.fertilizerType === "ALL");
      const realDemandMT = allRow ? round(Number(allRow.quintals) / 10, 2) : 0;
      const isLiveDemand = realDemandMT > 0;
      const historicalUptakeMt = isLiveDemand
        ? realDemandMT
        : Number(r.historicalUptakeMt) || 50000;
      const fallbackHistorical = !isLiveDemand;

      let soilNeedIndex = Number(r.soilNeedIndex) || 1.0;
      const prof = soilMap.get(r.id);
      if (prof) {
        const score =
          (Number(prof.nDeficiencyPct || 0) +
            Number(prof.pDeficiencyPct || 0) +
            Number(prof.acidicAreaPct || 0)) /
          300;
        soilNeedIndex = round(
          Math.min(1.3, Math.max(0.8, 1.0 + score * 0.4 - 0.2)),
          2,
        );
      }

      return {
        id: r.id,
        name: r.name,
        code: r.code,
        historicalUptakeMt,
        soilNeedIndex,
        creditArrearsEtb: Number(r.creditArrearsEtb) || 0,
        quotaAllocationMt: Number(r.quotaAllocationMt) || 0,
        isLiveDemand,
        fallbackHistorical,
        // Split by what the region actually asked for (e.g. no "other" blends if it only requested NPSB and Urea)
        productShare: shareFromDemand(regTotals) ?? undefined,
      };
    });
  }

  private async compute(w: QuotaWeights, total: number, seasonCode?: string) {
    const inputs = await this.buildRegionInputs(seasonCode);
    return this.engine.compute(w, total, inputs);
  }

  private async nationalTotal(seasonCode?: string): Promise<number> {
    const season = seasonCode || (await this.settings.currentSeason());
    const seasonName = seasonFromName(season)?.name || season;
    const doc = await this.demandDocs.findOne({
      where: { season: seasonName },
      order: { version: "DESC" },
    });
    const netReq =
      doc?.content?.netImportRequirement?.netImportRequirementMT ??
      doc?.content?.netImportRequirement?.totalNetImportMT;
    if (netReq !== undefined && netReq !== null) {
      return Number(netReq);
    }
    const grossReq =
      doc?.content?.nationalDemand?.grossMT ??
      doc?.content?.nationalDemand?.totalDemandMT;
    if (grossReq !== undefined && grossReq !== null) {
      return Number(grossReq);
    }
    const s = await this.aggregation.nationalSummary(season);
    return s.grossNationalDemandMT || s.nationalTargetMT || 2350000;
  }

  async provisional(q: Record<string, unknown>, user?: AuthUser) {
    const saved = await this.getWeights();
    const pick = (key: keyof QuotaWeights) => {
      const raw = q[key];
      const v =
        raw === undefined || raw === null || raw === ""
          ? Number(saved[key])
          : Number(raw);
      if (!Number.isFinite(v) || v < 0 || v > 100) {
        throw Errors.unprocessable("Request validation failed", [
          { field: key, message: `${key} must be a number between 0 and 100` },
        ]);
      }
      return v;
    };
    const w: QuotaWeights = {
      historical: pick("historical"),
      soilIndex: pick("soilIndex"),
      arrearsPenalty: pick("arrearsPenalty"),
    };
    const season =
      typeof q.season === "string" && q.season
        ? q.season
        : await this.settings.currentSeason();
    // Regions only see quotas the Ministry has published. Until then they get nothing, and after that
    // the published figures (not a live recalculation).
    const regional = Boolean(user && !isNational(user));
    const total = regional ? 0 : Number(q.totalMT) || (await this.nationalTotal(season));
    const result = regional
      ? await this.publishedResult(season, w)
      : await this.compute(w, total, season);

    const seasonName = seasonFromName(season)?.name || season;
    const approvedReqs = await this.requests.find({
      where: {
        status: In(["APPROVED", "PARTIALLY_APPROVED", "APPEAL_APPROVED"]),
        season: seasonName,
      },
    });
    const deltaByRegion = new Map<string, number>();
    for (const req of approvedReqs) {
      const amt = Number(req.decisionMt || 0);
      if (!amt) continue;
      const signed = req.direction === "DECREASE" ? -amt : amt;
      deltaByRegion.set(req.regionId, (deltaByRegion.get(req.regionId) ?? 0) + signed);
    }
    // Approved adjustments (e.g. a regional appeal) are part of the quota now: fold them into the
    // region's quota, product split and delivery windows, and keep the engine figure as baseQuotaMT.
    const regionsWithDelta = result.regions.map((r) => {
      const delta = round(deltaByRegion.get(r.regionId) ?? 0, 2);
      if (!delta) return { ...r, adjustmentDeltaMT: 0 };
      const quota = Math.max(0, round(r.provisionalQuotaMT + delta, 2));
      const split = (total: number) => {
        const a = Math.round(total * 0.4);
        const b = Math.round(total * 0.35);
        return { window1MT: a, window2MT: b, window3MT: Math.max(0, total - a - b) };
      };
      const share =
        shareFromAmounts(r.npsbMT, r.ureaMT, r.otherMT) ?? DEFAULT_SHARE;
      const { NPSB: npsbMT, UREA: ureaMT, OTHER: otherMT } = splitTotal(quota, share);
      return {
        ...r,
        baseQuotaMT: r.provisionalQuotaMT,
        adjustmentDeltaMT: delta,
        provisionalQuotaMT: quota,
        changeVsCurrentMT: r.changeVsCurrentMT + delta,
        npsbMT,
        ureaMT,
        otherMT,
        deliveryWindows: split(quota),
        byFertilizer: {
          NPSB: { totalMT: npsbMT, ...split(npsbMT) },
          UREA: { totalMT: ureaMT, ...split(ureaMT) },
          OTHER: { totalMT: otherMT, ...split(otherMT) },
        },
      };
    });

    if (user && !isNational(user)) {
      const scoped = regionsWithDelta.filter((r) =>
        unitVisible(user, { regionId: r.regionId }),
      );
      return { ...result, regions: scoped };
    }
    return { ...result, regions: regionsWithDelta };
  }

  private async publishedResult(season: string, w: QuotaWeights) {
    const run = await this.runs.findOne({
      where: { status: "PUBLISHED", season },
      order: { createdAt: "DESC" },
    });
    if (!run) return this.engine.compute(w, 0, []);
    return run.results as unknown as ReturnType<QuotaEngineService["compute"]>;
  }

  /** What a user may see of a run: regions only get published runs, limited to their own region. */
  private scopeRun<T extends { results?: any }>(user: AuthUser | undefined, run: T): T {
    if (!user || isNational(user) || !run.results?.regions) return run;
    return {
      ...run,
      results: {
        ...run.results,
        regions: (run.results.regions as any[]).filter((r) => unitVisible(user, { regionId: r.regionId })),
      },
    };
  }

  async simulateRun(dto: CreateQuotaRunDto, user: AuthUser) {
    const w: QuotaWeights = dto.weights
      ? {
          historical: dto.weights.historical,
          soilIndex: dto.weights.soilIndex,
          arrearsPenalty: dto.weights.arrearsPenalty,
        }
      : await this.getWeights();
    this.engine.validateWeights(w);
    const season = dto.season || (await this.settings.currentSeason());
    const total = dto.totalMT || (await this.nationalTotal(season));
    const result = await this.compute(w, total, season);

    const baseline = await this.runs.findOne({
      where: { season, status: "PUBLISHED" },
      order: { createdAt: "DESC" },
    });

    const baselineRegions = (baseline?.results?.regions as any[]) || [];
    const varianceVsBaseline = result.regions.map((r) => {
      const b = baselineRegions.find((x: any) => x.regionId === r.regionId);
      const baseMT = b ? Number(b.provisionalQuotaMT) : 0;
      const deltaMT = r.provisionalQuotaMT - baseMT;
      const deltaPct = baseMT > 0 ? round((deltaMT / baseMT) * 100, 2) : 0;
      return {
        regionId: r.regionId,
        regionName: r.regionName,
        simulatedMT: r.provisionalQuotaMT,
        baselineMT: baseMT,
        deltaMT,
        deltaPct,
      };
    });

    return {
      simulated: true,
      label: dto.label || "Scenario Simulation",
      season,
      baselineRunId: baseline?.id || null,
      varianceVsBaseline,
      ...result,
    };
  }

  async regionTable(user: AuthUser) {
    const rows = (await this.regions.find({ order: { sort: "ASC" } })).filter(
      (r) => unitVisible(user, { regionId: r.id }),
    );
    const counts = await this.requests
      .createQueryBuilder("r")
      .select("r.regionId", "regionId")
      .addSelect("COUNT(*)", "c")
      .where("r.status IN (:...s)", { s: PENDING_REQUEST })
      .groupBy("r.regionId")
      .getRawMany();
    const byRegion = Object.fromEntries(
      counts.map((c) => [c.regionId, Number(c.c)]),
    );
    return rows.map((r) => ({
      ...this.hierarchy.regionToFrontend(r),
      npsbMT: Math.round(r.quotaAllocationMt * DEFAULT_SHARE.NPSB),
      ureaMT: Math.round(r.quotaAllocationMt * DEFAULT_SHARE.UREA),
      pendingAdjustmentRequests: byRegion[r.id] || 0,
    }));
  }

  runToFrontend(r: QuotaRun, approvedAdjustmentMT = 0) {
    // Approved appeals count towards the runs that are (or will be) the live baseline
    const live = r.status === "PROVISIONAL" || r.status === "PUBLISHED";
    return {
      approvedAdjustmentMT: live ? round(approvedAdjustmentMT, 2) : 0,
      id: r.id,
      season: r.season,
      algorithmVersion: r.algorithmVersion,
      weights: r.weights,
      nationalTotalMT: r.nationalTotalMt,
      status: r.status,
      label: r.label,
      createdBy: r.createdBy,
      createdAt: stamp(r.createdAt),
      results: r.results,
    };
  }

  async createRun(user: AuthUser, dto: CreateQuotaRunDto, ctx: RequestContext) {
    const w: QuotaWeights = dto.weights
      ? {
          historical: dto.weights.historical,
          soilIndex: dto.weights.soilIndex,
          arrearsPenalty: dto.weights.arrearsPenalty,
        }
      : await this.getWeights();
    const season = dto.season || (await this.settings.currentSeason());
    const total = dto.totalMT || (await this.nationalTotal(season));
    const result = await this.compute(w, total, season);
    const scenario = dto.scenario ?? false;
    const id = shortId("QRUN");
    const run = await this.ds.transaction(async (m) => {
      const saved = await m.getRepository(QuotaRun).save(
        m.getRepository(QuotaRun).create({
          id,
          season,
          algorithmVersion: this.engine.algorithmVersion,
          weights: w,
          nationalTotalMt: total,
          results: result,
          status: scenario ? "SCENARIO" : "PROVISIONAL",
          label: dto.label || null,
          createdBy: user.name,
        }),
      );
      await this.audit.record(
        user,
        "PROVISIONAL_QUOTA_GENERATED",
        id,
        { weights: w, totalMT: total, scenario },
        ctx,
        m,
      );
      return saved;
    });
    return {
      ...this.runToFrontend(run),
      message: "Provisional quotas recalculated across all regions!",
    };
  }

  async listRuns(user?: AuthUser) {
    let rows = await this.runs.find({ order: { createdAt: "DESC" } });
    if (user && !isNational(user)) rows = rows.filter((r) => r.status === "PUBLISHED");
    const adj = Array.from((await this.approvedDeltasByRegion()).values()).reduce((a, b) => a + b, 0);
    return rows.map((r) => this.scopeRun(user, this.runToFrontend(r, adj)));
  }

  async getRun(id: string, user?: AuthUser) {
    const r = await this.runs.findOneBy({ id });
    if (!r || (user && !isNational(user) && r.status !== "PUBLISHED")) throw Errors.notFound("Quota run");
    const adj = Array.from((await this.approvedDeltasByRegion()).values()).reduce((a, b) => a + b, 0);
    return this.scopeRun(user, this.runToFrontend(r, adj));
  }

  async compareRuns(
    query: { ids?: string; runA?: string; runB?: string } | string | undefined,
  ) {
    let ids: string[] = [];
    if (typeof query === "string") {
      ids = query
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (query?.runA && query?.runB) {
      ids = [query.runA, query.runB];
    } else if (query?.ids) {
      ids = String(query.ids)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (ids.length < 2)
      throw Errors.badRequest("Provide ?ids=RUN1,RUN2 or ?runA=RUN1&runB=RUN2");

    const runs: ReturnType<QuotaRunsService["runToFrontend"]>[] = [];
    for (const id of ids) {
      const r = await this.runs.findOneBy({ id });
      if (!r) throw Errors.notFound(`Quota run ${id}`);
      runs.push(this.runToFrontend(r));
    }

    const firstRunRegions = (runs[0].results?.regions as any[]) || [];
    const deltaMatrix = firstRunRegions.map((r) => {
      const quotas = runs.map((run) => {
        const match = (run.results?.regions as any[])?.find(
          (x: any) => x.regionId === r.regionId,
        );
        return {
          runId: run.id,
          label: run.label || run.id,
          quotaMT: match?.provisionalQuotaMT ?? 0,
          npsbMT: match?.npsbMT ?? 0,
          ureaMT: match?.ureaMT ?? 0,
          sharePercent: match?.sharePercent ?? 0,
        };
      });
      const qA = quotas[0]?.quotaMT ?? 0;
      const qB = quotas[1]?.quotaMT ?? 0;
      const deltaMT = qB - qA;
      const deltaPct = qA > 0 ? round((deltaMT / qA) * 100, 2) : 0;

      return {
        regionId: r.regionId,
        regionName: r.regionName,
        quotas,
        deltaMT,
        deltaPct,
      };
    });

    return {
      runs: runs.map((r) => ({
        id: r.id,
        label: r.label,
        season: r.season,
        weights: r.weights,
        status: r.status,
        nationalTotalMT: r.nationalTotalMT,
      })),
      deltaMatrix,
      regions: deltaMatrix,
    };
  }

  /** Net approved adjustment (MT) per region: the engine's own numbers never include these. */
  private async approvedDeltasByRegion(em?: import("typeorm").EntityManager): Promise<Map<string, number>> {
    const repo = em ? em.getRepository(QuotaAdjustmentRequest) : this.requests;
    const approved = await repo.find({
      where: { status: In(["APPROVED", "PARTIALLY_APPROVED", "APPEAL_APPROVED"]) },
    });
    const out = new Map<string, number>();
    for (const req of approved) {
      const amt = Number(req.decisionMt || 0);
      if (!amt) continue;
      out.set(req.regionId, (out.get(req.regionId) ?? 0) + (req.direction === "DECREASE" ? -amt : amt));
    }
    return out;
  }

  async publishRun(
    user: AuthUser,
    id: string,
    cred: { pin?: string; password?: string },
    ctx: RequestContext,
  ) {
    return this.ds.transaction(async (m) => {
      const runRepo = m.getRepository(QuotaRun);
      const run = await runRepo.findOneBy({ id });
      if (!run) throw Errors.notFound("Quota run");
      if (run.status !== "PROVISIONAL")
        throw Errors.conflict(
          `Only PROVISIONAL runs can be published (this one is ${run.status})`,
        );
      const results = run.results;
      const signature = await this.signatures.sign(
        user,
        cred,
        "QUOTA_RUN",
        run.id,
        (results.regions as any[]).map((r) => [
          r.regionId,
          r.provisionalQuotaMT,
        ]),
        m,
      );
      await runRepo.update(
        { status: "PUBLISHED", season: run.season },
        { status: "SUPERSEDED" },
      );
      await runRepo.update({ id: run.id }, { status: "PUBLISHED" });
      // Publishing must not wipe out adjustments that were already approved (e.g. a region's appeal)
      const deltas = await this.approvedDeltasByRegion(m);
      for (const r of results.regions as any[]) {
        const q: number = Math.max(0, round(r.provisionalQuotaMT + (deltas.get(r.regionId) ?? 0), 2));
        // Split by what the region requested; fall back to the run's own split
        const demandRows = await m.getRepository(DemandTotal).find({
          where: {
            seasonId: seasonFromName(run.season)?.id || run.season,
            unitId: r.regionId,
            stage: "REGION_APPROVED",
          },
        });
        const { NPSB: npsb, UREA: urea, OTHER: other } = splitTotal(
          q,
          shareFromDemand(demandRows) ??
            shareFromAmounts(r.npsbMT, r.ureaMT, r.otherMT) ??
            DEFAULT_SHARE,
        );
        await m
          .getRepository(Region)
          .update({ id: r.regionId }, { quotaAllocationMt: q });
        const lines = await m.getRepository(QuotaAllocation).findBy({
          level: "REGION",
          regionId: r.regionId,
          season: run.season,
        });
        for (const l of lines) {
          await m.getRepository(QuotaAllocation).update(
            { id: l.id },
            {
              npsbMt: npsb,
              ureaMt: urea,
              otherMt: other,
              version: l.version + 1,
            },
          );
        }
        // First publication for this region and season: create its regional allocation line, which the
        // region then approves and cascades down to its zones.
        if (lines.length === 0) {
          const baseId = `QA-${r.code}-REGION`;
          const taken = await m.getRepository(QuotaAllocation).findOneBy({ id: baseId });
          await m.getRepository(QuotaAllocation).insert({
            id: taken ? shortId("QA-REGION") : baseId,
            level: "REGION",
            parentId: null,
            regionId: r.regionId,
            unitId: r.regionId,
            recipientName: r.regionName,
            season: run.season,
            npsbMt: npsb,
            ureaMt: urea,
            otherMt: other,
            status: "Planned",
            approvalStatus: "PENDING",
            createdBy: user.name,
            sort: 1,
          });
        }
        await this.notifications.notify(
          {
            role: "REGION",
            unitId: r.regionId,
            title: "Provisional quota issued",
            message: `${r.regionName}: ${fmtMT(q)} (${r.sharePercent}% of national). Review and request adjustments if needed.`,
            channels: ["IN_APP", "EMAIL", "SMS"],
          },
          m,
        );
      }
      await this.audit.record(
        user,
        "PROVISIONAL_QUOTA_PUBLISHED",
        run.id,
        { signatureId: signature.id },
        ctx,
        m,
      );
      return {
        ...this.runToFrontend((await runRepo.findOneBy({ id }))!),
        signature,
      };
    });
  }

  async requestToFrontend(
    r: QuotaAdjustmentRequest,
    regionNames?: Record<string, string>,
    preloadedComments?: Awaited<ReturnType<CommentsService["list"]>>,
  ) {
    const regionName = regionNames
      ? regionNames[r.regionId]
      : (await this.regions.findOneBy({ id: r.regionId }))?.name;
    const comments =
      preloadedComments ?? (await this.comments.list("QUOTA_REQUEST", r.id));
    return {
      id: r.id,
      regionId: r.regionId,
      regionName,
      direction: r.direction,
      amountMT: r.amountMt,
      justificationType: r.justificationType,
      justification: r.justification,
      evidence: r.evidence || [],
      status: r.status,
      decisionMT: r.decisionMt,
      decisionComments: r.decisionComments,
      decidedBy: r.decidedBy,
      appealReason: r.appealReason,
      createdBy: r.createdBy,
      createdAt: stamp(r.createdAt),
      updatedAt: stamp(r.updatedAt),
      comments: comments.map((c) => ({
        author: c.author,
        text: c.text,
        at: c.createdAt,
      })),
    };
  }

  private async regionNames(): Promise<Record<string, string>> {
    return Object.fromEntries(
      (await this.regions.find()).map((r) => [r.id, r.name]),
    );
  }

  private async getRequest(
    id: string,
    user: AuthUser,
    repo: Repository<QuotaAdjustmentRequest> = this.requests,
    act = false,
  ) {
    const r = await repo.findOneBy({ id });
    if (!r) throw Errors.notFound("Adjustment request");
    if (act)
      assertInScope(user, { regionId: r.regionId }, "adjustment request");
    else
      assertUnitVisible(user, { regionId: r.regionId }, "adjustment request");
    return r;
  }

  private async reload(id: string) {
    return this.requestToFrontend((await this.requests.findOneBy({ id }))!);
  }

  async listRequests(user: AuthUser) {
    const season = await this.settings.currentSeason();
    const rows = (
      await this.requests.find({ where: { season }, order: { createdAt: "DESC" } })
    ).filter((r) => unitVisible(user, { regionId: r.regionId }));
    const names = await this.regionNames();
    const commentsByRequest = await this.comments.listByScopes(
      "QUOTA_REQUEST",
      rows.map((r) => r.id),
    );
    return Promise.all(
      rows.map((r) =>
        this.requestToFrontend(r, names, commentsByRequest.get(r.id) ?? []),
      ),
    );
  }

  async requestStats(user: AuthUser) {
    const season = await this.settings.currentSeason();
    const rows = (
      await this.requests.find({ where: { season }, order: { createdAt: "ASC" } })
    ).filter((r) => unitVisible(user, { regionId: r.regionId }));
    const quotas = Object.fromEntries(
      (await this.regions.find()).map((r) => [r.id, r.quotaAllocationMt]),
    );
    const byRegion: Record<
      string,
      {
        regionId: string;
        approved: number;
        rejected: number;
        pending: number;
        adjustmentPcts: number[];
      }
    > = {};
    for (const r of rows) {
      const s = (byRegion[r.regionId] ||= {
        regionId: r.regionId,
        approved: 0,
        rejected: 0,
        pending: 0,
        adjustmentPcts: [],
      });
      if (/APPROVED/.test(r.status)) s.approved++;
      else if (/REJECTED/.test(r.status)) s.rejected++;
      else s.pending++;
      if (r.decisionMt)
        s.adjustmentPcts.push(
          (r.decisionMt / quotas[r.regionId]) *
            100 *
            (r.direction === "DECREASE" ? -1 : 1),
        );
    }
    const types: Record<string, number> = {};
    for (const r of rows)
      types[r.justificationType] = (types[r.justificationType] || 0) + 1;
    return {
      pendingCount: rows.filter((r) => PENDING_REQUEST.includes(r.status))
        .length,
      byRegion: Object.values(byRegion).map(({ adjustmentPcts, ...s }) => ({
        ...s,
        avgAdjustmentPct: adjustmentPcts.length
          ? round(
              adjustmentPcts.reduce((a, b) => a + b, 0) / adjustmentPcts.length,
              2,
            )
          : 0,
      })),
      commonJustificationTypes: Object.entries(types)
        .sort((a, b) => b[1] - a[1])
        .map(([type, count]) => ({ type, count })),
    };
  }

  async createRequest(
    user: AuthUser,
    dto: CreateAdjustmentRequestDto,
    ctx: RequestContext,
  ) {
    const deadline = await this.settings.get<string | null>(
      "quotaRequestDeadline",
      null,
    );
    if (deadline && nowStamp() > deadline)
      throw Errors.conflict(
        `The adjustment request window closed on ${deadline}`,
      );
    if (!user.regionId)
      throw Errors.badRequest("Your account is not attached to a region");
    const season = await this.settings.currentSeason();
    const ongoing = await this.requests.findOne({
      where: { regionId: user.regionId, status: In(PENDING_REQUEST), season },
    });
    if (ongoing) {
      throw Errors.conflict(
        `You currently have a pending adjustment request (${ongoing.id}). Wait for a decision before submitting a new one.`,
      );
    }
    const id = shortId("QAR");
    const body = {
      direction: dto.direction,
      amountMT: dto.amountMT,
      justificationType: dto.justificationType,
      justification: dto.justification,
      evidence: (dto.evidence || []).map((e) => ({
        name: e.name,
        ...(e.url ? { url: e.url } : {}),
        ...(e.documentId ? { documentId: e.documentId } : {}),
      })),
    };
    await this.ds.transaction(async (m) => {
      await m.getRepository(QuotaAdjustmentRequest).insert({
        id,
        regionId: user.regionId!,
        season,
        direction: body.direction,
        amountMt: body.amountMT,
        justificationType: body.justificationType,
        justification: body.justification,
        evidence: body.evidence,
        createdBy: user.name,
      });
      await this.audit.record(
        user,
        "QUOTA_ADJUSTMENT_REQUESTED",
        id,
        body,
        ctx,
        m,
      );
      await this.notifications.notify(
        {
          role: "MOA",
          title: "Quota adjustment request",
          message: `${user.name}: ${body.direction} ${fmtMT(body.amountMT)} (${body.justificationType})`,
          channels: ["IN_APP", "EMAIL"],
        },
        m,
      );
    });
    return this.reload(id);
  }

  async reviewRequest(user: AuthUser, id: string) {
    const r = await this.getRequest(id, user);
    if (r.status !== "SUBMITTED")
      throw Errors.conflict(`Request is ${r.status}`);
    await this.requests.update({ id: r.id }, { status: "UNDER_REVIEW" });
    return this.reload(r.id);
  }

  async decideRequest(
    user: AuthUser,
    id: string,
    dto: AdjustmentDecisionDto,
    ctx: RequestContext,
  ) {
    const r = await this.getRequest(id, user);
    if (!["SUBMITTED", "UNDER_REVIEW"].includes(r.status))
      throw Errors.conflict(`Request is ${r.status}`);
    if (dto.decision === "REJECTED" && !dto.comments)
      throw Errors.badRequest("Comments are required when rejecting");
    return this.applyDecision(user, r, dto, ctx, false);
  }

  async appeal(
    user: AuthUser,
    id: string,
    dto: AppealDto,
    ctx: RequestContext,
  ) {
    const r = await this.getRequest(id, user, this.requests, true);
    if (!["REJECTED", "PARTIALLY_APPROVED"].includes(r.status))
      throw Errors.conflict(
        "Only rejected or partially approved requests can be appealed",
      );
    await this.ds.transaction(async (m) => {
      await m
        .getRepository(QuotaAdjustmentRequest)
        .update({ id: r.id }, { status: "APPEALED", appealReason: dto.reason });
      await this.audit.record(
        user,
        "QUOTA_DECISION_APPEALED",
        r.id,
        { reason: dto.reason },
        ctx,
        m,
      );
      await this.notifications.notify(
        {
          role: "MOA",
          title: "Quota decision appealed",
          message: `${r.id}: ${dto.reason}`,
          channels: ["IN_APP", "EMAIL"],
        },
        m,
      );
    });
    return this.reload(r.id);
  }

  async appealDecision(
    user: AuthUser,
    id: string,
    dto: AdjustmentDecisionDto,
    ctx: RequestContext,
  ) {
    const r = await this.getRequest(id, user);
    if (r.status !== "APPEALED")
      throw Errors.conflict("Request is not under appeal");
    return this.applyDecision(user, r, dto, ctx, true);
  }

  private async applyDecision(
    user: AuthUser,
    r: QuotaAdjustmentRequest,
    dto: AdjustmentDecisionDto,
    ctx: RequestContext,
    appeal: boolean,
  ) {
    const { decision, decisionMT, comments } = dto;
    await this.ds.transaction(async (m) => {
      const signature = await this.signatures.sign(
        user,
        dto,
        "QUOTA_ADJUSTMENT",
        r.id,
        { decision, decisionMT },
        m,
      );
      const approvedMT =
        decision === "REJECTED"
          ? 0
          : decision === "APPROVED"
            ? r.amountMt
            : (decisionMT as number);
      if (
        decision === "PARTIALLY_APPROVED" &&
        !(decisionMT !== undefined && decisionMT > 0 && decisionMT < r.amountMt)
      ) {
        throw Errors.badRequest(
          "Partial approval needs decisionMT between 0 and the requested amount",
        );
      }
      const status = appeal
        ? decision === "REJECTED"
          ? "APPEAL_REJECTED"
          : "APPEAL_APPROVED"
        : decision;
      await m.getRepository(QuotaAdjustmentRequest).update(
        { id: r.id },
        {
          status,
          decisionMt: approvedMT,
          decisionComments: comments || null,
          decidedBy: user.name,
        },
      );
      if (approvedMT > 0) {
        const delta = r.direction === "INCREASE" ? approvedMT : -approvedMT;
        const region = await m
          .getRepository(Region)
          .findOneBy({ id: r.regionId });
        if (region)
          await m
            .getRepository(Region)
            .update(
              { id: region.id },
              { quotaAllocationMt: region.quotaAllocationMt + delta },
            );
        const lines = await m
          .getRepository(QuotaAllocation)
          .findBy({ level: "REGION", regionId: r.regionId });
        for (const l of lines) {
          // Spread the change the same way the line is already split
          const d = splitDelta(delta, shareFromAmounts(l.npsbMt, l.ureaMt, l.otherMt) ?? DEFAULT_SHARE);
          await m.getRepository(QuotaAllocation).update(
            { id: l.id },
            {
              npsbMt: l.npsbMt + d.NPSB,
              ureaMt: l.ureaMt + d.UREA,
              otherMt: l.otherMt + d.OTHER,
              version: l.version + 1,
            },
          );
        }
        const letters = await m
          .getRepository(QuotaLetter)
          .findBy({ regionId: r.regionId });
        for (const letter of letters) {
          if (letter.content) {
            const c: any = { ...letter.content };
            const baseMT = Number(
              c.totalAllocatedMT ??
                c.totalQuota?.totalMT ??
                (region?.quotaAllocationMt || 0),
            );
            const newTotal = baseMT + delta;
            const oldFb = c.fertilizerBreakdown ?? c.totalQuota ?? {};
            const { NPSB: newNpsb, UREA: newUrea, OTHER: newOther } = splitTotal(
              newTotal,
              shareFromAmounts(Number(oldFb.NPSB || 0), Number(oldFb.UREA || 0), Number(oldFb.OTHER || 0)) ?? DEFAULT_SHARE,
            );
            const nw1 = Math.round(newTotal * 0.4);
            const nw2 = Math.round(newTotal * 0.35);
            const nw3 = Math.max(0, newTotal - nw1 - nw2);

            c.totalQuota = {
              totalMT: newTotal,
              NPSB: newNpsb,
              UREA: newUrea,
              OTHER: newOther,
            };
            c.totalAllocatedMT = newTotal;
            c.fertilizerBreakdown = {
              NPSB: newNpsb,
              UREA: newUrea,
              OTHER: newOther,
            };
            c.deliveryWindows = {
              window1BasalMT: nw1,
              window2MainMT: nw2,
              window3LateMT: nw3,
            };
            c.deliverySchedule = {
              window1MT: nw1,
              window2MT: nw2,
              window3MT: nw3,
            };

            await m
              .getRepository(QuotaLetter)
              .update({ id: letter.id }, { content: c });
          }
        }
      }
      await this.audit.record(
        user,
        appeal ? "QUOTA_APPEAL_DECIDED" : "QUOTA_ADJUSTMENT_DECIDED",
        r.id,
        { decision: status, approvedMT, comments, signatureId: signature.id },
        ctx,
        m,
      );
      await this.notifications.notify(
        {
          role: "REGION",
          unitId: r.regionId,
          title: `Quota adjustment ${status.replace("_", " ").toLowerCase()}`,
          message: `${r.direction} ${fmtMT(r.amountMt)} → ${fmtMT(approvedMT)} approved. ${comments || ""}`,
          channels: ["IN_APP", "EMAIL", "SMS"],
        },
        m,
      );
    });
    return this.reload(r.id);
  }

  async createMeeting(
    user: AuthUser,
    dto: CreateQuotaMeetingDto,
    ctx: RequestContext,
  ) {
    const id = shortId("QM");
    const meeting = await this.ds.transaction(async (m) => {
      const saved = await m.getRepository(QuotaMeeting).save(
        m.getRepository(QuotaMeeting).create({
          id,
          season: dto.season,
          title: dto.title,
          agenda: dto.agenda,
          meetingUrl: dto.meetingUrl || null,
          scope: dto.scope === "BILATERAL" ? "BILATERAL" : "ALL",
          targetRegionId: dto.scope === "BILATERAL" ? dto.targetRegionId || null : null,
          invitees: cleanInvitees(dto.targetAttendees),
          status: "SCHEDULED",
          scheduledAt: (() => {
            if (!dto.scheduledAt) return new Date();
            const d = new Date(dto.scheduledAt);
            return isNaN(d.getTime()) ? new Date() : d;
          })(),
          attendees: [
            {
              userId: user.id,
              name: user.name,
              role: user.role,
              regionId: user.regionId || undefined,
              joinedAt: nowStamp(),
            },
          ],
          agreedAdjustments: [],
          createdBy: user.name,
        }),
      );
      await this.audit.record(
        user,
        "QUOTA_MEETING_SCHEDULED",
        id,
        { title: dto.title, season: dto.season },
        ctx,
        m,
      );
      return saved;
    });
    return meeting;
  }

  async listMeetings(user: AuthUser, season?: string) {
    const qb = this.meetings
      .createQueryBuilder("m")
      .orderBy("m.createdAt", "DESC");
    if (season) qb.where("m.season = :season", { season });
    return qb.getMany();
  }

  async getMeeting(user: AuthUser, id: string) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound("Quota meeting");
    return m;
  }

  async joinMeeting(user: AuthUser, id: string) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound("Quota meeting");
    const existing = (m.attendees || []).some(
      (a) => (Boolean(a.userId) && a.userId === user.id) || (a.name === user.name && a.role === user.role),
    );
    const status = m.status === "SCHEDULED" ? "IN_SESSION" : m.status;
    if (!existing) {
      const attendees = [
        ...(m.attendees || []),
        {
          userId: user.id,
          name: user.name,
          role: user.role,
          regionId: user.regionId || undefined,
          joinedAt: nowStamp(),
        },
      ];
      await this.meetings.update({ id }, { attendees, status });
      m.attendees = attendees;
      m.status = status;
    } else if (m.status !== status) {
      await this.meetings.update({ id }, { status });
      m.status = status;
    }
    return m;
  }

  // ---------------- Meeting polls ----------------

  private canManagePolls(user: AuthUser) {
    return (user.permissions ?? []).includes("quota:generate");
  }

  /** Read-modify-write of the polls list under a row lock so simultaneous votes are never lost. */
  private async mutatePolls<T>(id: string, fn: (m: QuotaMeeting, polls: MeetingPoll[]) => T): Promise<T> {
    return this.ds.transaction(async (em) => {
      const repo = em.getRepository(QuotaMeeting);
      const m = await repo.findOne({ where: { id }, lock: { mode: "pessimistic_write" } });
      if (!m) throw Errors.notFound("Quota meeting");
      const polls = [...(m.polls || [])];
      const result = fn(m, polls);
      await repo.update({ id }, { polls });
      return result;
    });
  }

  private pollView(p: MeetingPoll, userId: string) {
    const counts: Record<string, number> = {};
    for (const ids of Object.values(p.votes || {})) for (const o of ids) counts[o] = (counts[o] || 0) + 1;
    return {
      id: p.id,
      question: p.question,
      status: p.status,
      multiple: Boolean(p.multiple),
      options: p.options.map((o) => ({ id: o.id, text: o.text, votes: counts[o.id] || 0 })),
      totalVotes: Object.keys(p.votes || {}).length,
      myVote: (p.votes || {})[userId] ?? [],
      createdAt: p.createdAt,
    };
  }

  async listPolls(user: AuthUser, id: string) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound("Quota meeting");
    const manager = this.canManagePolls(user);
    return (m.polls || [])
      .filter((p) => manager || p.status !== "DRAFT")
      .map((p) => this.pollView(p, user.id));
  }

  async createPoll(user: AuthUser, id: string, dto: CreateMeetingPollDto) {
    const options = dto.options.filter(Boolean).map((text) => ({ id: shortId("OPT"), text }));
    if (options.length < 2) throw Errors.conflict("A poll needs at least two options");
    return this.mutatePolls(id, (m, polls) => {
      if (m.status === "CONCLUDED") throw Errors.conflict("Meeting already concluded");
      const poll: MeetingPoll = {
        id: shortId("POLL"),
        question: dto.question,
        options,
        status: "DRAFT",
        multiple: Boolean(dto.multiple),
        votes: {},
        createdBy: user.name,
        createdAt: new Date().toISOString(),
      };
      polls.push(poll);
      return this.pollView(poll, user.id);
    });
  }

  async updatePoll(user: AuthUser, id: string, pollId: string, dto: UpdateMeetingPollDto) {
    return this.mutatePolls(id, (m, polls) => {
      if (m.status === "CONCLUDED") throw Errors.conflict("Meeting already concluded");
      const p = polls.find((x) => x.id === pollId);
      if (!p) throw Errors.notFound("Poll");
      if (dto.question || dto.options) {
        if (p.status !== "DRAFT") throw Errors.conflict("Only draft polls can be edited");
        if (dto.question) p.question = dto.question;
        if (dto.options) p.options = dto.options.filter(Boolean).map((text) => ({ id: shortId("OPT"), text }));
      }
      if (dto.status) p.status = dto.status;
      return this.pollView(p, user.id);
    });
  }

  async deletePoll(user: AuthUser, id: string, pollId: string) {
    return this.mutatePolls(id, (m, polls) => {
      const i = polls.findIndex((x) => x.id === pollId);
      if (i < 0) throw Errors.notFound("Poll");
      polls.splice(i, 1);
      return { success: true, id: pollId };
    });
  }

  async votePoll(user: AuthUser, id: string, pollId: string, dto: VoteMeetingPollDto) {
    return this.mutatePolls(id, (m, polls) => {
      if (m.status === "CONCLUDED") throw Errors.conflict("Meeting already concluded");
      const p = polls.find((x) => x.id === pollId);
      if (!p) throw Errors.notFound("Poll");
      if (p.status !== "OPEN") throw Errors.conflict("This poll is not open for voting");
      const valid = new Set(p.options.map((o) => o.id));
      const chosen = Array.from(new Set(dto.optionIds));
      if (chosen.some((o) => !valid.has(o))) throw Errors.conflict("Unknown poll option");
      if (!p.multiple && chosen.length > 1) throw Errors.conflict("Choose only one option");
      p.votes = { ...(p.votes || {}), [user.id]: chosen };
      return this.pollView(p, user.id);
    });
  }

  /** Active institutional user accounts that can be invited to a meeting (no users:manage needed). */
  async listStakeholderUsers() {
    const rows = await this.users.find({
      where: { active: true, role: In(MEETING_STAKEHOLDER_ROLES) },
      order: { fullName: "ASC" },
    });
    return rows.map((u) => ({
      id: u.id,
      name: u.fullName,
      email: u.email,
      role: u.role,
      regionId: u.regionId,
      title: u.title,
    }));
  }

  /** Issues a LiveKit token for the meeting room and records the caller as present. */
  async issueMeetingToken(user: AuthUser, id: string) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound("Quota meeting");
    if (m.status === "CONCLUDED") throw Errors.conflict("Meeting already concluded");
    if (!this.livekit.isConfigured()) return { configured: false as const };
    const issued = await this.livekit.createRoomToken({
      roomName: m.id,
      identity: user.id,
      name: user.name,
      metadata: { role: user.role, regionId: user.regionId },
      isAdmin: isNational(user),
    });
    await this.joinMeeting(user, id);
    return { configured: true as const, ...issued };
  }

  async generateMeetingMinutes(user: AuthUser, id: string) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound("Quota meeting");

    const attendeesText =
      (m.attendees || [])
        .map(
          (a) =>
            ` - ${a.name} (${a.role}${a.regionId ? ", " + a.regionId : ""})`,
        )
        .join("\n") || " - None recorded";
    const adjustmentsText =
      (m.agreedAdjustments || [])
        .map(
          (adj) => ` - ${adj.regionId}: ${fmtMT(adj.agreedMT)} (${adj.note})`,
        )
        .join("\n") || " - No adjustments recorded";

    const text = [
      "FEDERAL DEMOCRATIC REPUBLIC OF ETHIOPIA",
      "MINISTRY OF AGRICULTURE",
      "VIRTUAL QUOTA ALLOCATION & NEGOTIATION MINUTES",
      `Reference: ${m.id} | Season: ${m.season} | Date: ${stamp(m.scheduledAt || m.createdAt)}`,
      "",
      `Title: ${m.title}`,
      `Agenda: ${m.agenda}`,
      `Status: ${m.status}`,
      "",
      "ROLL CALL & ATTENDEES:",
      attendeesText,
      "",
      "AGREED ADJUSTMENTS & RESOLUTIONS:",
      adjustmentsText,
      "",
      "STATUTORY MANDATE:",
      "All quota determinations recorded in these minutes are issued under statutory authority of Proclamation No. 1078/2018.",
      `Generated by: ${user.name} on ${nowStamp()}`,
    ].join("\n");

    return {
      meetingId: m.id,
      season: m.season,
      title: m.title,
      minutesText: text,
      attendeesCount: (m.attendees || []).length,
      agreedAdjustmentsCount: (m.agreedAdjustments || []).length,
    };
  }

  async concludeMeeting(
    user: AuthUser,
    id: string,
    dto: ConcludeQuotaMeetingDto,
    ctx: RequestContext,
  ) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound("Quota meeting");
    if (m.status === "CONCLUDED")
      throw Errors.conflict("Meeting already concluded");

    const minutesRes = await this.generateMeetingMinutes(user, id);
    const minutes = dto.minutes || minutesRes.minutesText;
    const agreedAdjustments =
      dto.agreedAdjustments || m.agreedAdjustments || [];

    await this.ds.transaction(async (em) => {
      await em.getRepository(QuotaMeeting).update(
        { id },
        {
          status: "CONCLUDED",
          concludedAt: new Date(),
          minutes,
          agreedAdjustments,
        },
      );
      await this.audit.record(
        user,
        "QUOTA_MEETING_CONCLUDED",
        id,
        { agreedAdjustmentsCount: agreedAdjustments.length },
        ctx,
        em,
      );
    });

    return (await this.meetings.findOneBy({ id }))!;
  }

  async updateMeeting(user: AuthUser, id: string, dto: UpdateQuotaMeetingDto, ctx: RequestContext) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound('Quota meeting');
    if (m.status === 'CONCLUDED') throw Errors.conflict('Concluded meetings cannot be modified');

    if (dto.title) m.title = dto.title;
    if (dto.season) m.season = dto.season;
    if (dto.agenda) m.agenda = dto.agenda;
    if (dto.meetingUrl) m.meetingUrl = dto.meetingUrl;
    if (dto.targetAttendees !== undefined) m.invitees = cleanInvitees(dto.targetAttendees);
    if (dto.scheduledAt) m.scheduledAt = new Date(dto.scheduledAt);

    await this.meetings.save(m);
    await this.audit.record(user, 'QUOTA_MEETING_UPDATED', id, { title: m.title, scheduledAt: m.scheduledAt }, ctx);
    return m;
  }

  async deleteMeeting(user: AuthUser, id: string, ctx: RequestContext) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound('Quota meeting');
    if (m.status === 'CONCLUDED') throw Errors.conflict('Concluded meetings cannot be deleted');

    await this.meetings.delete({ id });
    await this.audit.record(user, 'QUOTA_MEETING_DELETED', id, { title: m.title }, ctx);
    return { success: true, id };
  }

  async toggleAttendee(user: AuthUser, id: string, dto: ToggleAttendeeAttendanceDto, ctx: RequestContext) {
    const m = await this.meetings.findOneBy({ id });
    if (!m) throw Errors.notFound('Quota meeting');

    const attendees = [...(m.attendees || [])];
    const idx = attendees.findIndex((a) =>
      dto.userId && a.userId
        ? a.userId === dto.userId
        : (a.name.toLowerCase() === dto.name.toLowerCase() && a.role === dto.role) ||
          (!dto.userId && Boolean(dto.regionId) && a.regionId === dto.regionId),
    );

    if (dto.present) {
      if (idx < 0) {
        attendees.push({
          userId: dto.userId,
          name: dto.name,
          role: dto.role,
          regionId: dto.regionId || undefined,
          joinedAt: nowStamp()
        });
      }
    } else {
      if (idx >= 0) {
        attendees.splice(idx, 1);
      }
    }

    const status = m.status === 'SCHEDULED' && attendees.length > 0 ? 'IN_SESSION' : m.status;
    await this.meetings.update({ id }, { attendees, status });
    m.attendees = attendees;
    m.status = status;
    return m;
  }
}
