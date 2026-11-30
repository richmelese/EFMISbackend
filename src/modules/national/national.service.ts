import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, EntityManager, In } from "typeorm";
import {
  FtwgActionItem,
  FtwgSession,
  FtwgVote,
} from "./entities/ftwg.entities";
import {
  DemandDocument,
  DocumentSignature,
} from "./entities/demand-document.entities";
import { RegionalSubmission } from "../regional/entities/regional-submission.entity";
import { User } from "../users/entities/user.entity";
import { RULES } from "../../common/constants/rules";
import { AuthUser, RequestContext } from "../../common/types/auth-user";
import { Errors } from "../../common/utils/errors";
import { nowStamp, sha256, stamp, toCsv } from "../../common/utils/helpers";
import { visibleRows } from "../../common/utils/scope";
import { AuditService } from "../audit/audit.service";
import {
  SignaturesService,
  SignatureCredentials,
} from "../signatures/signatures.service";
import { NotificationsService } from "../notifications/notifications.service";
import { CommentsService } from "../comments/comments.service";
import { SettingsService } from "../settings/settings.service";
import { AggregationService } from "../aggregation/aggregation.service";
import {
  CarryOverUpdate,
  NationalFiguresService,
} from "./national-figures.service";
import { CreateActionItemDto, CreateFtwgSessionDto } from "./dto/national.dto";
import { OutboxService } from "../outbox/outbox.service";
import PDFDocument from "pdfkit";

const DOC_NUMBER_LOCK = 4_242_013;

function jsonbOrder(value: any): any {
  if (Array.isArray(value)) return value.map(jsonbOrder);
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort((a, b) => {
      const la = Buffer.byteLength(a),
        lb = Buffer.byteLength(b);
      return la !== lb
        ? la - lb
        : Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
    const out: Record<string, any> = {};
    for (const k of keys)
      if (value[k] !== undefined) out[k] = jsonbOrder(value[k]);
    return out;
  }
  return value;
}

const contentHashOf = (content: unknown) => "sha256:" + sha256(content);

@Injectable()
export class NationalService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
    private readonly notifications: NotificationsService,
    private readonly comments: CommentsService,
    private readonly settings: SettingsService,
    private readonly aggregation: AggregationService,
    private readonly figures: NationalFiguresService,
    private readonly outbox: OutboxService,
  ) {}

  private m(manager?: EntityManager): EntityManager {
    return manager ?? this.ds.manager;
  }

  private scopeRegions<
    T extends {
      regions: Array<{ id: string }>;
      regionsWithPartialData: Array<{ id: string }>;
    },
  >(user: AuthUser, s: T): T {
    const own = <R extends { id: string }>(rows: R[]) =>
      visibleRows(user, rows, (r) => ({ regionId: r.id }));
    return {
      ...s,
      regions: own(s.regions),
      regionsWithPartialData: own(s.regionsWithPartialData),
    };
  }

  private scopeDocument<D extends { content: any } | null>(
    user: AuthUser,
    d: D,
  ): D {
    const rows = d?.content?.regionalBreakdown;
    if (!d || !Array.isArray(rows)) return d;
    return {
      ...d,
      content: {
        ...d.content,
        regionalBreakdown: visibleRows(user, rows, (r: { id: string }) => ({
          regionId: r.id,
        })),
      },
    };
  }

  private async enrichRegionalSubmissions(s: any, seasonCode?: string) {
    const code = seasonCode || s.seasonCode || s.season;
    const subs = await this.ds.getRepository(RegionalSubmission).find({
      where: { seasonId: code },
      order: { version: "DESC" },
    });
    const subByRegion = new Map<string, RegionalSubmission>();
    for (const sub of subs) {
      if (!subByRegion.has(sub.regionId)) subByRegion.set(sub.regionId, sub);
    }
    const regions = s.regions.map((r: any) => {
      const sub = subByRegion.get(r.id);
      if (!sub) return r;
      let approvalStatus = r.approvalStatus;
      if (
        sub.status === "ACKNOWLEDGED" ||
        sub.status === "SUBMITTED" ||
        sub.status === "RECEIVED"
      ) {
        approvalStatus = "Submitted to MoA";
      } else if (sub.status === "PENDING_APPROVAL") {
        approvalStatus = "Approved by BoA";
      } else if (sub.status === "RETURNED") {
        approvalStatus = "Returned for Revision";
      } else if (sub.status === "DRAFT") {
        approvalStatus = "Pending Regional Signoff";
      }
      return {
        ...r,
        approvalStatus,
        receiptNo: sub.receiptNo,
        acknowledgedAt: sub.acknowledgedAt ? stamp(sub.acknowledgedAt) : null,
      };
    });
    return { ...s, regions };
  }

  async summary(user: AuthUser, seasonId?: string) {
    const latest = await this.ds
      .getRepository(FtwgSession)
      .find({ order: { createdAt: "DESC", id: "DESC" }, take: 1 });
    const nationalSummary = await this.enrichRegionalSubmissions(
      await this.aggregation.nationalSummary(seasonId),
      seasonId,
    );
    return {
      national: this.scopeRegions(user, nationalSummary),
      netImport: await this.figures.netImport(),
      carryOverStocks: await this.figures.carryOver(),
      ftwg: latest[0] ? await this.ftwgSession(latest[0].id, user) : null,
      demandDocument: this.scopeDocument(user, await this.latestDocument()),
    };
  }

  async grossDemand(user: AuthUser, seasonId?: string) {
    const nationalSummary = await this.enrichRegionalSubmissions(
      await this.aggregation.nationalSummary(seasonId),
      seasonId,
    );
    return this.scopeRegions(user, nationalSummary);
  }

  netImport(seasonId?: string) {
    return this.figures.netImport(seasonId);
  }

  carryOver() {
    return this.figures.carryOver();
  }

  async updateCarryOver(
    user: AuthUser,
    type: string,
    changes: CarryOverUpdate,
    ctx: RequestContext,
  ) {
    let result: any;
    await this.ds.transaction(async (m) => {
      result = await this.figures.updateCarryOver(user, type, changes, m);
      await this.audit.record(
        user,
        "CARRY_OVER_ADJUSTED",
        type.toUpperCase(),
        {
          old: result.before,
          new: result.after,
          reason: changes.justification,
        },
        ctx,
        m,
      );
    });
    return {
      ...(await this.figures.carryOver()),
      netImport: await this.figures.netImport(),
      adjustment: result,
    };
  }

  async exportNational(
    user: AuthUser,
    format: string | undefined,
    ctx: RequestContext,
    seasonId?: string,
  ): Promise<{ csv: string; filename: string } | Record<string, any>> {
    const nationalSummary = await this.enrichRegionalSubmissions(
      await this.aggregation.nationalSummary(seasonId),
      seasonId,
    );
    const s = this.scopeRegions(user, nationalSummary);
    await this.audit.record(
      user,
      "DATA_EXPORT",
      "NATIONAL_DEMAND",
      { format: format || "json" },
      ctx,
    );
    if (format === "csv") {
      const S = RULES.productSplit;
      const rows: unknown[][] = s.regions.map((r) => [
        r.name,
        r.demandMT,
        r.sharePercent,
        Math.round(r.demandMT * S.NPSB),
        Math.round(r.demandMT * S.UREA),
        r.approvalStatus,
        (r as any).receiptNo || "-",
      ]);
      rows.push([`Exported ${nowStamp()} by ${user.name}`]);
      return {
        filename: `efmis-national-demand-${nowStamp().slice(0, 10)}.csv`,
        csv: toCsv(
          [
            "Region",
            "Demand (MT)",
            "Share %",
            "NPSB (MT)",
            "Urea (MT)",
            "Approval Status",
            "Receipt No",
          ],
          rows,
        ),
      };
    }
    return { exportedAt: nowStamp(), exportedBy: user.name, ...s };
  }

  async ftwgSession(
    id: string,
    user?: AuthUser,
    manager?: EntityManager,
  ): Promise<any> {
    const m = this.m(manager);
    const s = await m.getRepository(FtwgSession).findOneBy({ id });
    if (!s) throw Errors.notFound("FTWG session");
    const votes = await m
      .getRepository(FtwgVote)
      .find({ where: { sessionId: id }, order: { createdAt: "ASC" } });
    const users = votes.length
      ? await m
          .getRepository(User)
          .find({ where: { id: In(votes.map((v) => v.userId)) } })
      : [];
    const nameOf = (uid: string) =>
      users.find((u) => u.id === uid)?.fullName ?? uid;
    const count = (v: string) => votes.filter((x) => x.vote === v).length;
    const mine = user ? votes.find((v) => v.userId === user.id) : undefined;
    const items = await m
      .getRepository(FtwgActionItem)
      .find({ where: { sessionId: id }, order: { id: "ASC" } });
    const [{ cnt }] = await m.query(
      `SELECT count(*)::int AS cnt FROM users u LEFT JOIN roles r ON r.id = u.role WHERE u.active = true AND (u.role IN ('FTWG', 'FTWG_CHAIR') OR r.base_role = 'FTWG')`,
    );
    const eligibleMembers = Number(cnt || 0);
    const minVotesRequired = Math.max(1, Math.ceil(eligibleMembers * 0.5));
    const totalCast =
      s.baseInFavor + s.baseOpposed + s.baseAbstain + votes.length;
    const quorumMet = totalCast >= minVotesRequired;
    const participationPct =
      eligibleMembers > 0
        ? Math.min(100, Math.round((totalCast / eligibleMembers) * 100))
        : 100;
    return {
      id: s.id,
      title: s.title,
      agenda: s.agenda,
      status: s.status,
      decision: s.decision,
      createdAt: stamp(s.createdAt),
      closedAt: stamp(s.closedAt),
      inFavor: s.baseInFavor + count("FAVOR"),
      opposed: s.baseOpposed + count("OPPOSE"),
      abstain: s.baseAbstain + count("ABSTAIN"),
      eligibleMembers,
      minVotesRequired,
      quorumMet,
      participationPct,
      voted: !!mine,
      myVote: mine ? mine.vote : null,
      votes: votes.map((v) => ({
        member: nameOf(v.userId),
        vote: v.vote,
        comment: v.comment,
        at: stamp(v.createdAt),
      })),
      comments: await this.comments.list("FTWG", id),
      actionItems: items.map((a) => ({
        id: a.id,
        description: a.description,
        assignee: a.assignee,
        dueDate: a.dueDate,
        status: a.status,
      })),
    };
  }

  async listSessions(user: AuthUser) {
    const rows = await this.ds
      .getRepository(FtwgSession)
      .find({ select: { id: true }, order: { createdAt: "DESC", id: "DESC" } });
    const out: any[] = [];
    for (const r of rows) out.push(await this.ftwgSession(r.id, user));
    return out;
  }

  async createSession(
    user: AuthUser,
    dto: CreateFtwgSessionDto,
    ctx: RequestContext,
  ) {
    const id = dto.id || `FTWG-SESSION-${Date.now().toString(36).toUpperCase()}`;
    await this.ds.transaction(async (m) => {
      await m
        .getRepository(FtwgSession)
        .insert({ id, title: dto.title, agenda: dto.agenda || null });
      if (dto.actionItems?.length) {
        const repo = m.getRepository(FtwgActionItem);
        await repo.save(
          dto.actionItems.map((item) =>
            repo.create({
              sessionId: id,
              description: item.description,
              assignee: item.assignee || null,
              dueDate: item.dueDate || null,
            }),
          ),
        );
      }
      await this.audit.record(user, "FTWG_SESSION_OPENED", id, null, ctx, m);
    });
    return this.ftwgSession(id, user);
  }

  async deleteSession(
    user: AuthUser,
    sessionId: string,
    ctx: RequestContext,
  ) {
    await this.ds.transaction(async (m) => {
      const s = await m.getRepository(FtwgSession).findOneBy({ id: sessionId });
      if (!s) throw Errors.notFound("FTWG session");
      await m.getRepository(FtwgVote).delete({ sessionId });
      await m.getRepository(FtwgActionItem).delete({ sessionId });
      await this.comments.removeByScope("FTWG", sessionId, m);
      await m.getRepository(FtwgSession).delete({ id: sessionId });
      await this.audit.record(
        user,
        "FTWG_SESSION_DELETED",
        sessionId,
        { title: s.title },
        ctx,
        m,
      );
    });
    return { deleted: true, id: sessionId };
  }

  async castVote(
    user: AuthUser,
    sessionId: string,
    vote: string,
    comment: string | undefined,
    ctx: RequestContext,
  ) {
    await this.ds.transaction(async (m) => {
      const s = await m
        .getRepository(FtwgSession)
        .createQueryBuilder("s")
        .setLock("pessimistic_write")
        .where("s.id = :id", { id: sessionId })
        .getOne();
      if (!s) throw Errors.notFound("FTWG session");
      if (s.status !== "OPEN")
        throw Errors.conflict("Voting is closed for this session");
      if (
        await m.getRepository(FtwgVote).existsBy({ sessionId, userId: user.id })
      )
        throw Errors.conflict("You have already voted in this session");
      await m
        .getRepository(FtwgVote)
        .insert({ sessionId, userId: user.id, vote, comment: comment || null });
      await this.audit.record(
        user,
        "FTWG_VOTE_CAST",
        sessionId,
        { vote },
        ctx,
        m,
      );
    });
    return {
      ...(await this.ftwgSession(sessionId, user)),
      message: `Vote [${vote}] successfully recorded in FTWG consensus ledger!`,
    };
  }

  async closeSession(
    user: AuthUser,
    sessionId: string,
    decision: string | undefined,
    ctx: RequestContext,
  ) {
    await this.ds.transaction(async (m) => {
      await m
        .getRepository(FtwgSession)
        .createQueryBuilder("s")
        .setLock("pessimistic_write")
        .where("s.id = :id", { id: sessionId })
        .getOne();
      const s = await this.ftwgSession(sessionId, user, m);
      if (s.status !== "OPEN") throw Errors.conflict("Session already closed");
      if (!s.quorumMet) {
        throw Errors.conflict(
          `At least 50% of FTWG members (${s.minVotesRequired} of ${s.eligibleMembers}) must vote before closing this session`,
        );
      }
      const prefix = s.inFavor > s.opposed ? "CONSENSUS_REACHED" : "NO_CONSENSUS";
      const defaultNote =
        s.inFavor > s.opposed
          ? "national demand endorsed"
          : "returned to MoA for revision";
      const note = decision?.trim();
      const outcome = note
        ? note.startsWith("CONSENSUS_REACHED") || note.startsWith("NO_CONSENSUS")
          ? note
          : `${prefix}: ${note}`
        : `${prefix}: ${defaultNote}`;
      await m
        .getRepository(FtwgSession)
        .update(
          { id: sessionId },
          { status: "CLOSED", decision: outcome, closedAt: new Date() },
        );
      await this.audit.record(
        user,
        "CONSENSUS_VOTE_CLOSED",
        sessionId,
        { decision: outcome, inFavor: s.inFavor, opposed: s.opposed },
        ctx,
        m,
      );
    });
    return this.ftwgSession(sessionId, user);
  }

  async minutes(sessionId: string) {
    const s = await this.ftwgSession(sessionId);
    const lines = [
      `MINUTES - ${s.title}`,
      `Session: ${s.id} | Status: ${s.status} | Opened: ${s.createdAt}${s.closedAt ? " | Closed: " + s.closedAt : ""}`,
      `Agenda: ${s.agenda || "-"}`,
      "",
      `Vote tally: In favour ${s.inFavor} | Opposed ${s.opposed} | Abstain ${s.abstain}`,
      ...s.votes.map(
        (v: any) =>
          `  - ${v.member}: ${v.vote}${v.comment ? ' ("' + v.comment + '")' : ""} at ${v.at}`,
      ),
      "",
      "Discussion:",
      ...s.comments.map(
        (c: any) => `  [${c.createdAt}] ${c.author}: ${c.text}`,
      ),
      "",
      "Action items:",
      ...(s.actionItems.length
        ? s.actionItems.map(
            (a: any) =>
              `  - ${a.description} (owner: ${a.assignee || "TBD"}, due ${a.dueDate || "TBD"}, ${a.status})`,
          )
        : ["  - none recorded"]),
      "",
      `Decision: ${s.decision || "Pending"}`,
    ];
    return {
      sessionId,
      title: s.title,
      agenda: s.agenda,
      status: s.status,
      openedAt: s.createdAt,
      closedAt: s.closedAt,
      tally: {
        inFavor: s.inFavor,
        opposed: s.opposed,
        abstain: s.abstain,
      },
      votes: s.votes,
      comments: s.comments,
      actionItems: s.actionItems,
      decision: s.decision,
      generatedAt: nowStamp(),
      text: lines.join("\n"),
    };
  }

  async addSessionComment(
    user: AuthUser,
    sessionId: string,
    text: string,
    parentId?: number,
  ) {
    const session = await this.ds
      .getRepository(FtwgSession)
      .findOneBy({ id: sessionId });
    if (!session) throw Errors.notFound("FTWG session");
    const comment = await this.comments.add(
      user,
      "FTWG",
      sessionId,
      text,
      parentId,
    );
    return comment;
  }

  async updateSessionComment(
    user: AuthUser,
    sessionId: string,
    commentId: number,
    text: string,
  ) {
    const session = await this.ds
      .getRepository(FtwgSession)
      .findOneBy({ id: sessionId });
    if (!session) throw Errors.notFound("FTWG session");
    return this.comments.update(user, "FTWG", sessionId, commentId, text);
  }

  async deleteSessionComment(
    user: AuthUser,
    sessionId: string,
    commentId: number,
  ) {
    const session = await this.ds
      .getRepository(FtwgSession)
      .findOneBy({ id: sessionId });
    if (!session) throw Errors.notFound("FTWG session");
    return this.comments.remove(user, "FTWG", sessionId, commentId);
  }

  async addActionItem(
    user: AuthUser,
    sessionId: string,
    dto: CreateActionItemDto,
    ctx: RequestContext,
  ) {
    await this.ds.transaction(async (m) => {
      if (!(await m.getRepository(FtwgSession).existsBy({ id: sessionId })))
        throw Errors.notFound("FTWG session");
      const saved = await m.getRepository(FtwgActionItem).save(
        m.getRepository(FtwgActionItem).create({
          sessionId,
          description: dto.description,
          assignee: dto.assignee || null,
          dueDate: dto.dueDate || null,
        }),
      );
      await this.audit.record(
        user,
        "FTWG_ACTION_ITEM_CREATED",
        sessionId,
        { actionItemId: saved.id },
        ctx,
        m,
      );
    });
    return this.ftwgSession(sessionId, user);
  }

  async updateActionItem(
    user: AuthUser,
    itemId: number,
    status: string,
    ctx: RequestContext,
  ) {
    const sessionId = await this.ds.transaction(async (m) => {
      const item = await m
        .getRepository(FtwgActionItem)
        .findOneBy({ id: itemId });
      if (!item) throw Errors.notFound("Action item");
      await m.getRepository(FtwgActionItem).update({ id: item.id }, { status });
      await this.audit.record(
        user,
        "FTWG_ACTION_ITEM_UPDATED",
        item.sessionId,
        {
          actionItemId: item.id,
          old: { status: item.status },
          new: { status },
        },
        ctx,
        m,
      );
      return item.sessionId;
    });
    return this.ftwgSession(sessionId, user);
  }

  async docToFrontend(
    doc: DemandDocument,
    manager?: EntityManager,
  ): Promise<any> {
    const sigs = await this.m(manager)
      .getRepository(DocumentSignature)
      .find({ where: { documentId: doc.id }, order: { step: "ASC" } });
    const signatories: any[] = [];
    for (const s of sigs) {
      const sig = s.signatureId
        ? await this.signatures.findById(s.signatureId)
        : null;
      signatories.push({
        step: s.step,
        title: s.title,
        role: s.role,
        name: s.signerName,
        signerName: s.signerName,
        signed: s.status === "SIGNED",
        status: s.status,
        date: s.signedAt,
        signedAt: s.signedAt,
        hash: sig ? `sha256:${sig.signatureHash.slice(0, 8)}...` : null,
        signatureId: s.signatureId,
        comments: s.comments,
      });
    }
    const next = sigs.find((s) => s.status === "PENDING");
    const rawContent = (doc.content ?? {}) as Record<string, any>;
    const content = { ...rawContent };
    if (content.netImportRequirement && !content.netImportRequirement.byFertilizer) {
      const g = content.nationalDemand?.byFertilizer || { NPSB: 0, UREA: 0, OTHER: 0 };
      const totalGross = content.netImportRequirement.grossNationalDemandMT || (g.NPSB + g.UREA + g.OTHER) || 1;
      const usable = content.netImportRequirement.usableCarryOverMT || 0;
      const npsbGross = g.NPSB || Math.round(totalGross * 0.58);
      const ureaGross = g.UREA || Math.round(totalGross * 0.38);
      const otherGross = g.OTHER || Math.max(0, totalGross - npsbGross - ureaGross);
      const npsbUsable = Math.round(usable * (npsbGross / totalGross));
      const ureaUsable = Math.round(usable * (ureaGross / totalGross));
      const otherUsable = Math.max(0, usable - npsbUsable - ureaUsable);
      content.netImportRequirement = {
        ...content.netImportRequirement,
        byFertilizer: {
          NPSB: { grossMT: npsbGross, usableCarryOverMT: npsbUsable, netImportMT: Math.max(0, npsbGross - npsbUsable) },
          UREA: { grossMT: ureaGross, usableCarryOverMT: ureaUsable, netImportMT: Math.max(0, ureaGross - ureaUsable) },
          OTHER: { grossMT: otherGross, usableCarryOverMT: otherUsable, netImportMT: Math.max(0, otherGross - otherUsable) },
        },
      };
    }
    if (!content.procurementSchedule || content.procurementSchedule.length === 0) {
      if (content.netImportRequirement?.suggestedProcurementSchedule?.length) {
        content.procurementSchedule = content.netImportRequirement.suggestedProcurementSchedule;
      } else {
        const netMT = content.netImportRequirement?.netImportRequirementMT || 0;
        if (netMT > 0) {
          content.procurementSchedule = [
            { window: "Window 1 (Urgent / Meher Basal & Top-Dressing)", sharePct: 40, mt: Math.round(netMT * 0.4) },
            { window: "Window 2 (Main Season Distribution)", sharePct: 35, mt: Math.round(netMT * 0.35) },
            { window: "Window 3 (Late Top-Dressing & Buffer Stock)", sharePct: 25, mt: Math.round(netMT * 0.25) },
          ];
        }
      }
    }
    return {
      id: doc.id,
      documentNo: doc.docNo,
      season: doc.season,
      version: doc.version,
      status: doc.status,
      watermark: doc.status === "FINAL" ? "Official Document" : "Draft",
      contentHash: doc.contentHash,
      createdAt: stamp(doc.createdAt),
      finalizedAt: doc.finalizedAt,
      content,
      signatories,
      verificationCode: `VERIFY-MOA-${doc.docNo}`,
      nextSignatory: next ? { step: next.step, title: next.title } : null,
    };
  }

  async listDocuments(user: AuthUser) {
    const docs = await this.ds
      .getRepository(DemandDocument)
      .find({ order: { createdAt: "DESC", id: "DESC" } });
    const out: any[] = [];
    for (const d of docs)
      out.push(this.scopeDocument(user, await this.docToFrontend(d)));
    return out;
  }

  async latestDocumentFor(user: AuthUser): Promise<any | null> {
    return this.scopeDocument(user, await this.latestDocument());
  }

  async latestDocument(): Promise<any | null> {
    const docs = await this.ds
      .getRepository(DemandDocument)
      .find({ order: { createdAt: "DESC", id: "DESC" }, take: 1 });
    return docs[0] ? this.docToFrontend(docs[0]) : null;
  }

  async getDocument(user: AuthUser, id: string, ctx: RequestContext) {
    const d = await this.ds.getRepository(DemandDocument).findOneBy({ id });
    if (!d) throw Errors.notFound("Demand document");
    await this.audit.record(user, "DOCUMENT_ACCESSED", d.id, null, ctx);
    return this.scopeDocument(user, await this.docToFrontend(d));
  }

  async createDocument(
    user: AuthUser,
    ctx: RequestContext,
    ftwgSessionId?: string,
  ) {
    const meta = await this.settings.get<any>("systemMetadata", {});
    const summary = await this.aggregation.nationalSummary();
    const net = await this.figures.netImport();
    const id = await this.ds.transaction(async (m) => {
      await m.query("SELECT pg_advisory_xact_lock($1)", [DOC_NUMBER_LOCK]);
      const docs = m.getRepository(DemandDocument);
      const open = await docs.findOne({
        where: { status: "SIGNING" },
        select: { id: true },
      });
      if (open)
        throw Errors.conflict(
          `Document ${open.id} is still in the signing workflow`,
        );
      const ftwgRepo = m.getRepository(FtwgSession);
      const ftwgSession = ftwgSessionId
        ? await ftwgRepo.findOneBy({ id: ftwgSessionId })
        : await ftwgRepo.findOne({
            where: { status: "CLOSED" },
            order: { closedAt: "DESC" },
          });
      if (
        !ftwgSession ||
        ftwgSession.status !== "CLOSED" ||
        !ftwgSession.decision?.startsWith("CONSENSUS_REACHED")
      ) {
        throw Errors.conflict(
          "An FTWG session must be closed with CONSENSUS_REACHED before generating the formal Demand Document",
        );
      }
      const year = new Date().getFullYear();
      const count = await docs.count();
      const docNo = `MOA/DEMAND/${year}/${String(count + 1).padStart(4, "0")}`;
      const version = (await docs.countBy({ season: meta.currentSeason })) + 1;
      const content = jsonbOrder({
        title: `Formal National Fertilizer Demand Approval - ${meta.currentSeason}`,
        letterhead:
          "Federal Democratic Republic of Ethiopia - Ministry of Agriculture",
        nationalDemand: {
          grossMT: summary.grossNationalDemandMT,
          byFertilizer: summary.byFertilizer,
          bySeason: summary.bySeason,
        },
        regionalBreakdown: summary.regions,
        netImportRequirement: net,
        supportingEvidence: [
          "NSIS soil overlay analysis",
          "5-year uptake trend analysis",
          `FTWG consensus session: ${ftwgSession.title} (${ftwgSession.id})`,
        ],
        procurementSchedule: net.suggestedProcurementSchedule,
        proclamation: meta.proclamationRef ?? null,
      });
      const docId =
        count === 0
          ? `DOC-DEMAND-${year}-FINAL`
          : `DOC-DEMAND-${year}-${String(count + 1).padStart(3, "0")}`;
      await docs.insert({
        id: docId,
        docNo,
        season: meta.currentSeason,
        version,
        status: "SIGNING",
        content,
        contentHash: contentHashOf(content),
        createdBy: user.id || null,
      });
      await m.getRepository(DocumentSignature).insert(
        RULES.demandDocumentSigningOrder.map((s) => ({
          documentId: docId,
          step: s.step,
          role: s.role,
          title: s.title,
          status: "PENDING",
        })),
      );
      await this.audit.record(
        user,
        "DEMAND_DOCUMENT_GENERATED",
        docId,
        { documentNo: docNo, version },
        ctx,
        m,
      );
      await this.notifications.notify(
        {
          role: "FTWG",
          title: "Demand document awaiting your signature",
          message: `${docNo} is ready for FTWG Chair signature`,
          link: `/national/documents/${docId}`,
          channels: ["IN_APP", "EMAIL"],
        },
        m,
      );
      return docId;
    });
    return this.docToFrontend(
      (await this.ds.getRepository(DemandDocument).findOneBy({ id }))!,
    );
  }

  async signDocument(
    user: AuthUser,
    docId: string,
    cred: SignatureCredentials | null,
    ctx: RequestContext,
    opts: { reject?: boolean; comments?: string } = {},
  ) {
    await this.ds.transaction(async (m) => {
      const d = await m
        .getRepository(DemandDocument)
        .createQueryBuilder("d")
        .setLock("pessimistic_write")
        .where("d.id = :id", { id: docId })
        .getOne();
      if (!d) throw Errors.notFound("Demand document");
      if (d.status !== "SIGNING")
        throw Errors.conflict(`Document is ${d.status}; it cannot be signed`);
      const sigRepo = m.getRepository(DocumentSignature);
      const steps = await sigRepo.find({
        where: { documentId: docId },
        order: { step: "ASC" },
      });
      const pending = steps.find((s) => s.status === "PENDING");
      if (!pending) throw Errors.conflict("All signatures already collected");
      if (pending.role !== user.role)
        throw Errors.forbidden(
          `Next signatory is the ${pending.title} (role ${pending.role}); signing is sequential`,
        );

      if (opts.reject) {
        if (!opts.comments)
          throw Errors.badRequest(
            "Comments are required when rejecting the document",
          );
        await sigRepo.update(
          { documentId: docId, step: pending.step },
          {
            status: "REJECTED",
            signerName: user.name,
            userId: user.id,
            signedAt: nowStamp(),
            comments: opts.comments,
          },
        );
        await m
          .getRepository(DemandDocument)
          .update({ id: docId }, { status: "REJECTED" });
        await this.audit.record(
          user,
          "DEMAND_DOCUMENT_REJECTED",
          d.id,
          { step: pending.step, comments: opts.comments },
          ctx,
          m,
        );
        await this.notifications.notify(
          {
            role: "MOA",
            title: "Demand document returned for revision",
            message: `${user.name} rejected ${d.docNo}: ${opts.comments}`,
          },
          m,
        );
        return;
      }

      const sig = await this.signatures.sign(
        user,
        cred,
        "DEMAND_DOCUMENT",
        docId,
        { contentHash: d.contentHash, step: pending.step },
        m,
      );
      const nextStep = steps.find(
        (s) => s.status === "PENDING" && s.step > pending.step,
      );
      const isLast = !nextStep;
      const signedAt = nowStamp().slice(0, 16);
      await sigRepo.update(
        { documentId: docId, step: pending.step },
        {
          status: "SIGNED",
          signerName: user.name,
          userId: user.id,
          signatureId: sig.id,
          signedAt,
        },
      );
      if (isLast)
        await m
          .getRepository(DemandDocument)
          .update({ id: docId }, { status: "FINAL", finalizedAt: signedAt });
      await this.audit.record(
        user,
        isLast ? "DIGITAL_SIGNATURE_APPLIED" : "DOC_CO_SIGNATURE",
        d.id,
        { step: pending.step, signatureId: sig.id },
        ctx,
        m,
      );
      if (isLast) {
        await this.outbox.enqueue(
          {
            channel: "EMAIL",
            payload: {
              target: "EABC_PROCUREMENT",
              subject: `Official National Fertilizer Demand Approved - ${d.docNo}`,
              docNo: d.docNo,
              season: d.season,
              grossMT: d.content?.nationalDemand?.grossMT,
              netImportMT:
                d.content?.netImportRequirement?.netImportRequirementMT,
              action: "INITIATE_IMPORT_TENDERS",
            },
            dedupeKey: `DEMAND-EABC-${d.id}`,
          },
          m,
        );
        await this.outbox.enqueue(
          {
            channel: "EMAIL",
            payload: {
              target: "REGIONAL_BUREAU_HEADS",
              subject: `National Fertilizer Demand Endorsement Confirmation - ${d.docNo}`,
              docNo: d.docNo,
              season: d.season,
              regionalBreakdown: d.content?.regionalBreakdown,
              action: "CONFIRM_REGIONAL_QUOTAS",
            },
            dedupeKey: `DEMAND-REGIONS-${d.id}`,
          },
          m,
        );
        await this.notifications.notify(
          {
            role: "EABC",
            title: "National demand finalised",
            message: `${d.docNo} signed by all signatories. Procurement request will follow.`,
            channels: ["IN_APP", "EMAIL"],
          },
          m,
        );
        await this.notifications.notify(
          {
            role: "REGION",
            title: "National demand finalised",
            message: `${d.docNo} is now official.`,
          },
          m,
        );
      } else {
        await this.notifications.notify(
          {
            role: nextStep.role,
            title: "Demand document awaiting your signature",
            message: `${d.docNo} requires the ${nextStep.title} signature`,
            channels: ["IN_APP", "EMAIL"],
          },
          m,
        );
      }
    });
    return this.docToFrontend(
      (await this.ds.getRepository(DemandDocument).findOneBy({ id: docId }))!,
    );
  }

  async verifyDocument(id: string) {
    const d = await this.ds.getRepository(DemandDocument).findOneBy({ id });
    if (!d) throw Errors.notFound("Demand document");
    const contentIntact = [d.content, jsonbOrder(d.content)].some(
      (c) => contentHashOf(c) === d.contentHash,
    );
    const sigs = await this.ds
      .getRepository(DocumentSignature)
      .find({ where: { documentId: d.id }, order: { step: "ASC" } });
    const signatures: any[] = [];
    for (const s of sigs) {
      signatures.push({
        step: s.step,
        title: s.title,
        signer: s.signerName,
        status: s.status,
        verification: s.signatureId
          ? await this.signatures.verify(s.signatureId, {
              contentHash: d.contentHash,
              step: s.step,
            })
          : null,
      });
    }
    return {
      documentId: d.id,
      documentNo: d.docNo,
      status: d.status,
      contentIntact,
      signatures,
      valid:
        contentIntact &&
        signatures.every(
          (s) => s.status !== "SIGNED" || !!s.verification?.valid,
        ),
    };
  }

  async generateDocumentPdf(
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const doc = await this.ds.getRepository(DemandDocument).findOneBy({ id });
    if (!doc) throw Errors.notFound("Demand document");

    const sigs = await this.ds
      .getRepository(DocumentSignature)
      .find({ where: { documentId: doc.id }, order: { step: "ASC" } });

    const pdf = new PDFDocument({
      size: "A4",
      margin: 40,
      bufferPages: true,
      info: {
        Title: `National Fertilizer Demand - ${doc.docNo}`,
        Author: "FDRE Ministry of Agriculture",
      },
    });

    const chunks: Buffer[] = [];
    pdf.on("data", (chunk: Buffer) => chunks.push(chunk));

    const done = new Promise<Buffer>((resolve, reject) => {
      pdf.on("end", () => resolve(Buffer.concat(chunks)));
      pdf.on("error", reject);
    });

    const left = pdf.page.margins.left;
    const width = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;

    // Header & Coat of Arms simulation
    pdf
      .font("Helvetica-Bold")
      .fontSize(13)
      .text("FEDERAL DEMOCRATIC REPUBLIC OF ETHIOPIA", left, 40, {
        align: "center",
        width,
      });
    pdf
      .fontSize(11)
      .text("MINISTRY OF AGRICULTURE", { align: "center", width });
    pdf
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#555")
      .text("Agricultural Input Marketing & Supply Directorate", {
        align: "center",
        width,
      });
    pdf.moveDown(0.5);
    pdf
      .moveTo(left, pdf.y)
      .lineTo(left + width, pdf.y)
      .strokeColor("#166534")
      .lineWidth(1.5)
      .stroke();
    pdf.moveDown(0.8);

    // Document Directive Title
    pdf
      .fillColor("#000")
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("FORMAL NATIONAL FERTILIZER DEMAND DIRECTIVE", left, pdf.y, {
        align: "center",
        width,
      });
    pdf
      .font("Helvetica")
      .fontSize(9)
      .text(
        `Document No: ${doc.docNo}   |   Season: ${doc.season} (v${doc.version})   |   Status: ${doc.status}`,
        { align: "center", width },
      );
    pdf.moveDown(0.8);

    // Watermark colors
    const watermarkText =
      doc.status === "FINAL"
        ? "OFFICIAL DOCUMENT - APPROVED"
        : "DRAFT - FOR REVIEW ONLY";
    const watermarkColor = doc.status === "FINAL" ? "#166534" : "#b91c1c";

    // Summary Section
    pdf
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#166534")
      .text("1. EXECUTIVE SUMMARY & NATIONAL TOTALS", left);
    pdf.font("Helvetica").fontSize(9).fillColor("#222");

    const gross = doc.content?.nationalDemand?.grossMT || 0;
    const net = doc.content?.netImportRequirement?.netImportRequirementMT || 0;
    const usableCO = doc.content?.netImportRequirement?.usableCarryOverMT || 0;

    pdf.text(`Gross National Demand: ${Number(gross).toLocaleString()} MT`);
    pdf.text(
      `Usable Carry-Over Stock Deduction: ${Number(usableCO).toLocaleString()} MT`,
    );
    pdf.text(
      `Net Import Requirement: ${Number(net).toLocaleString()} MT`,
    );
    pdf.moveDown(0.6);

    // Product Breakdown
    pdf
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#166534")
      .text("2. PRODUCT ALLOCATION (MT)", left);
    pdf.font("Helvetica").fontSize(8).fillColor("#222");
    const fert = doc.content?.nationalDemand?.byFertilizer || {};
    pdf.text(
      `UREA: ${Number(fert.UREA || 0).toLocaleString()} MT   |   NPS/NPSB: ${Number(fert.NPSB || 0).toLocaleString()} MT   |   OTHER: ${Number(fert.OTHER || 0).toLocaleString()} MT`,
    );
    pdf.moveDown(0.6);

    // Regional Summary Table
    pdf
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#166534")
      .text("3. REGIONAL BREAKDOWN", left);
    pdf.font("Helvetica-Bold").fontSize(8).fillColor("#000");

    const regY = pdf.y + 4;
    pdf.text("Region", left, regY, { width: 180 });
    pdf.text("Demand (MT)", left + 185, regY, { width: 90, align: "right" });
    pdf.text("Share %", left + 285, regY, { width: 60, align: "right" });
    pdf.text("Status", left + 360, regY, { width: 140 });

    pdf
      .moveTo(left, regY + 12)
      .lineTo(left + width, regY + 12)
      .strokeColor("#999")
      .lineWidth(0.5)
      .stroke();
    pdf.y = regY + 15;
    pdf.font("Helvetica").fontSize(8);

    const regions: any[] = doc.content?.regionalBreakdown || [];
    for (const r of regions.slice(0, 14)) {
      const rowY = pdf.y;
      pdf.text(r.name || r.id, left, rowY, { width: 180 });
      pdf.text(Number(r.demandMT || 0).toLocaleString(), left + 185, rowY, {
        width: 90,
        align: "right",
      });
      pdf.text(`${Number(r.sharePercent || 0).toFixed(1)}%`, left + 285, rowY, {
        width: 60,
        align: "right",
      });
      pdf.text(r.approvalStatus || "Pending", left + 360, rowY, { width: 140 });
      pdf.y = rowY + 11;
    }
    pdf.moveDown(0.8);

    // Sequential Signature Blocks
    pdf
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor("#166534")
      .text("4. FORMAL SIGNATURES & DIGITAL SEALS", left);
    pdf.moveDown(0.4);

    const sigColWidth = Math.floor(width / 3);
    const sigStartY = pdf.y;

    sigs.forEach((s, idx) => {
      const sigX = left + idx * sigColWidth;
      pdf
        .font("Helvetica-Bold")
        .fontSize(8)
        .fillColor("#000")
        .text(`Step ${s.step}: ${s.title}`, sigX, sigStartY, {
          width: sigColWidth - 10,
        });
      pdf
        .font("Helvetica")
        .fontSize(7)
        .fillColor(s.status === "SIGNED" ? "#166534" : "#666");
      pdf.text(`Status: ${s.status}`, sigX, pdf.y, {
        width: sigColWidth - 10,
      });
      pdf.text(`Signer: ${s.signerName || "Pending"}`, sigX, pdf.y, {
        width: sigColWidth - 10,
      });
      if (s.signedAt)
        pdf.text(`Date: ${s.signedAt}`, sigX, pdf.y, {
          width: sigColWidth - 10,
        });
      if (s.signatureId) {
        pdf.font("Courier").fontSize(6).fillColor("#444");
        pdf.text(`Sig: ${s.signatureId.slice(0, 16)}...`, sigX, pdf.y, {
          width: sigColWidth - 10,
        });
      }
    });

    // Verification Footer and Watermark on all pages
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);

      // Watermark in background
      pdf.save();
      pdf.fontSize(38).fillColor(watermarkColor).opacity(0.08);
      pdf.rotate(-25, {
        origin: [pdf.page.width / 2, pdf.page.height / 2],
      });
      pdf.text(watermarkText, 50, pdf.page.height / 2 - 30, {
        align: "center",
        width: pdf.page.width - 100,
      });
      pdf.restore();

      // Footer
      pdf.page.margins.bottom = 0;
      pdf
        .font("Helvetica")
        .fontSize(7)
        .fillColor("#666")
        .text(
          `Verification Code: VERIFY-MOA-${doc.docNo}   |   Content SHA-256: ${doc.contentHash.slice(0, 24)}...   |   Page ${i + 1} of ${range.count}`,
          left,
          pdf.page.height - 24,
          { width, align: "center", lineBreak: false },
        );
    }

    pdf.end();
    const buffer = await done;
    const safeDocNo = doc.docNo.replace(/[^A-Za-z0-9]/g, "-");
    return {
      buffer,
      filename: `efmis-demand-${safeDocNo}.pdf`,
    };
  }
}
