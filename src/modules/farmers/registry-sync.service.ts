import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import ExcelJS from "exceljs";
import { recommendationChanges } from "../demand/recommendation-changes";
import { DataSource, EntityManager, Repository } from "typeorm";
import { AuthUser, RequestContext } from "../../common/types/auth-user";
import { Errors } from "../../common/utils/errors";
import { nowStamp, parseStamp, stamp, toCsv } from "../../common/utils/helpers";
import {
  assertInScope,
  isNational,
  scopeCondition,
} from "../../common/utils/scope";
import { COUNTRY_UNIT_ID } from "../admin-units/admin-unit-backfill";
import { HierarchyService } from "../admin-units/hierarchy.service";
import { AuditService } from "../audit/audit.service";
import { NotificationsService } from "../notifications/notifications.service";
import { Farm } from "./entities/farm.entity";
import { Farmer } from "./entities/farmer.entity";
import {
  ChangeSource,
  FarmerChangeProposal,
} from "./entities/farmer-change-proposal.entity";
import {
  ChangeDecisionDto,
  ChangesQueryDto,
  RegistryRunQueryDto,
  SyncFarmersDto,
} from "./dto/farmer.dto";
import { DemandService } from "../demand/demand.service";
import { DemandSubmission } from "../demand/entities/demand-submission.entity";
import { DemandLine } from "../demand/entities/demand-line.entity";
import { Season } from "../seasons/entities/season.entity";
import {
  ChangeProposalDto,
  ReconciliationCountsDto,
  ReconciliationDto,
  ReconciliationRowDto,
  RegistryRunDto,
  VerificationIssueDto,
} from "./dto/farmer-view.dto";
import { FarmersService } from "./farmers.service";
import {
  atiDifferences,
  ChangeField,
  Difference,
  faydaDifferences,
  nameOf,
} from "./registry-sync-rules";
import { FarmerVerificationService } from "./verification.service";

const RESYNC_DAYS = 30;
const PENDING_FAYDA = "FAYDA_VERIFICATION_PENDING";
const FAILED_FAYDA = "FAYDA_VERIFICATION_FAILED";

const emptyRun = (): RegistryRunDto => ({
  checked: 0,
  faydaVerified: 0,
  faydaFailed: 0,
  landVerified: 0,
  landNotFound: 0,
  atiLinked: 0,
  atiNotFound: 0,
  atiConflict: 0,
  unavailable: 0,
  proposals: 0,
});

const COUNTS: Array<[keyof ReconciliationCountsDto, string]> = [
  ["farmers", "Farmers"],
  ["faydaVerified", "Fayda verified"],
  ["faydaPending", "Fayda pending"],
  ["faydaFailed", "Fayda failed"],
  ["farms", "Farms"],
  ["landVerified", "Land verified"],
  ["landPending", "Land pending"],
  ["landNotFound", "Land not found"],
  ["atiLinked", "ATI linked"],
  ["atiNotFound", "ATI not found"],
  ["atiPending", "ATI pending"],
  ["atiNotChecked", "ATI not checked"],
  ["atiConflict", "ATI conflict"],
  ["changesToReview", "Changes to review"],
];
const COUNT_KEYS = COUNTS.map(([k]) => k);

@Injectable()
export class FarmerRegistrySyncService {
  private readonly logger = new Logger("FarmerRegistrySync");
  private running = false;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectRepository(Farmer) private readonly farmerRepo: Repository<Farmer>,
    @InjectRepository(FarmerChangeProposal)
    private readonly proposals: Repository<FarmerChangeProposal>,
    private readonly farmers: FarmersService,
    private readonly verification: FarmerVerificationService,
    private readonly hierarchy: HierarchyService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    @Optional() private readonly demandService?: DemandService,
  ) {}


  @Cron(CronExpression.EVERY_DAY_AT_2AM, { name: "efmis-farmer-registry-sync" })
  async nightly() {
    if (!this.config.get<boolean>("schedulerEnabled") || this.running) return;
    try {
      const r = await this.run(null, { limit: 1000 });
      this.logger.log(`Registry sync: ${JSON.stringify(r)}`);
    } catch (e) {
      this.logger.error(`Registry sync failed: ${(e as Error).message}`);
    }
  }

  private async unitFilter(
    user: AuthUser | null,
    unitId?: string,
  ): Promise<{ sql: string; params: Record<string, unknown> }> {
    const parts: string[] = [];
    const params: Record<string, unknown> = {};
    if (user) {
      const s = scopeCondition(user, "f", "adminUnitId");
      parts.push(s.sql);
      Object.assign(params, s.params);
    }
    if (unitId) {
      const ref = await this.hierarchy.adminUnits.unitRef(unitId);
      if (!ref) throw Errors.notFound(`Administrative unit ${unitId}`);
      if (user) assertInScope(user, ref, "unit");
      parts.push(
        "f.adminUnitId IN (SELECT fu.id FROM admin_units fu WHERE fu.path <@ (SELECT fp.path FROM admin_units fp WHERE fp.id = :filterUnitId))",
      );
      params.filterUnitId = unitId;
    }
    return { sql: parts.length ? parts.join(" AND ") : "1=1", params };
  }

  async run(
    user: AuthUser | null,
    q: RegistryRunQueryDto = {},
    ctx: RequestContext = {},
  ): Promise<RegistryRunDto> {
    const limit = q.limit ?? 200;
    const scope = await this.unitFilter(user, q.unitId);
    const pending = await this.farmerRepo
      .createQueryBuilder("f")
      .where("f.deleted = false")
      .andWhere(scope.sql, scope.params)
      .andWhere(
        `(
        (f.faydaId IS NOT NULL AND f.faydaStatus = :pf)
        OR f.atiStatus IN ('PENDING', 'NOT_CHECKED')
        OR EXISTS (SELECT 1 FROM farms p WHERE p.farmer_id = f.id AND p.active AND p.land_cert_status = 'PENDING')
      )`,
        { pf: PENDING_FAYDA },
      )
      .orderBy("f.registryCheckedAt", "ASC", "NULLS FIRST")
      .addOrderBy("f.id", "ASC")
      .take(limit)
      .getMany();
    const due = await this.farmerRepo
      .createQueryBuilder("f")
      .where("f.deleted = false")
      .andWhere(scope.sql, scope.params)
      .andWhere(`f.faydaId IS NOT NULL AND f.faydaStatus = 'VERIFIED_ACTIVE'`)
      .andWhere(
        `(f.registryCheckedAt IS NULL OR f.registryCheckedAt < now() - make_interval(days => :days))`,
        { days: RESYNC_DAYS },
      )
      .andWhere(pending.length ? "f.id NOT IN (:...seen)" : "1=1", {
        seen: pending.map((f) => f.id),
      })
      .orderBy("f.registryCheckedAt", "ASC", "NULLS FIRST")
      .addOrderBy("f.id", "ASC")
      .take(limit)
      .getMany();

    this.running = true;
    const sum = emptyRun();
    try {
      for (const f of [...pending, ...due]) {
        try {
          await this.checkFarmer(f, user, sum);
          sum.checked++;
        } catch (e) {
          this.logger.warn(
            `Farmer ${f.id} not checked: ${(e as Error).message}`,
          );
        }
      }
    } finally {
      this.running = false;
    }
    if (user)
      await this.audit.record(
        user,
        "FARMER_REGISTRY_SYNC_RUN",
        q.unitId ?? null,
        { ...sum },
        { ...ctx, unitId: q.unitId ?? undefined },
      );
    return sum;
  }

  private async checkFarmer(
    f: Farmer,
    user: AuthUser | null,
    sum: RegistryRunDto,
  ): Promise<void> {
    const by = { user, farmerId: f.id };
    const set: Partial<Farmer> = {};
    const differences: Array<Difference & { source: ChangeSource }> = [];
    const verified: string[] = [];
    const failed: string[] = [];

    if (f.faydaId) {
      const { check } = await this.verification.fayda(f.faydaId, by);
      if (check.status === "VERIFIED") {
        if (f.faydaStatus !== "VERIFIED_ACTIVE") {
          set.faydaStatus = "VERIFIED_ACTIVE";
          sum.faydaVerified++;
          verified.push("Fayda");
        }
        if (!f.nationalIdNumber && check.record.nationalIdNumber)
          set.nationalIdNumber = check.record.nationalIdNumber;
        differences.push(
          ...faydaDifferences({ ...f, ...set }, check.record).map((d) => ({
            ...d,
            source: "FAYDA" as const,
          })),
        );
      } else if (check.status === "INVALID") {
        if (f.faydaStatus !== FAILED_FAYDA) {
          set.faydaStatus = FAILED_FAYDA;
          sum.faydaFailed++;
          failed.push("Fayda does not know this ID");
        }
      } else sum.unavailable++;
    }

    const farms = ((await this.farmers.farmsOf([f.id])).get(f.id) ?? []).filter(
      (p) => p.landCertStatus === "PENDING",
    );
    const farmUpdates: Array<{ id: string; status: Farm["landCertStatus"] }> =
      [];
    for (const p of farms) {
      if (!p.landCertNumber) continue;
      const { check } = await this.verification.land(p.landCertNumber, by);
      if (check.status === "VERIFIED") {
        farmUpdates.push({ id: p.id, status: "VERIFIED" });
        sum.landVerified++;
        verified.push(`land certificate ${p.landCertNumber}`);
      } else if (check.status === "NOT_FOUND") {
        farmUpdates.push({ id: p.id, status: "NOT_FOUND" });
        sum.landNotFound++;
        failed.push(
          `NRLAIS does not know land certificate ${p.landCertNumber}`,
        );
      } else sum.unavailable++;
    }

    if (["PENDING", "NOT_CHECKED", "LINKED"].includes(f.atiStatus)) {
      const { check } = await this.verification.ati(
        { faydaId: f.faydaId, fullName: f.name, kebeleId: f.adminUnitId },
        by,
      );
      if (check.status === "MATCH") {
        const holder = await this.farmerRepo.findOne({
          where: { atiFarmerId: check.record.atiFarmerId, deleted: false },
          select: ["id"],
        });
        if (holder && holder.id !== f.id) {
          set.atiStatus = "CONFLICT";
          sum.atiConflict++;
          failed.push(
            `the ATI record ${check.record.atiFarmerId} is linked to farmer ${holder.id}`,
          );
        } else {
          if (f.atiStatus !== "LINKED") {
            Object.assign(set, {
              atiStatus: "LINKED",
              atiFarmerId: check.record.atiFarmerId,
            });
            sum.atiLinked++;
          }
          differences.push(
            ...atiDifferences(f, check.record).map((d) => ({
              ...d,
              source: "ATI" as const,
            })),
          );
        }
      } else if (check.status === "REGISTERED_ELSEWHERE") {
        if (f.atiStatus !== "CONFLICT") {
          set.atiStatus = "CONFLICT";
          sum.atiConflict++;
          failed.push(
            `ATI holds this farmer in ${[check.record.kebele, check.record.woreda].filter(Boolean).join(", ") || "another kebele"}`,
          );
        }
      } else if (check.status === "NO_MATCH") {
        if (f.atiStatus !== "NOT_FOUND" && f.atiStatus !== "LINKED") {
          set.atiStatus = "NOT_FOUND";
          sum.atiNotFound++;
        }
      } else sum.unavailable++;
    }

    await this.ds.transaction(async (m) => {
      await m
        .getRepository(Farmer)
        .update({ id: f.id }, { ...set, registryCheckedAt: new Date() });
      for (const u of farmUpdates)
        await m
          .getRepository(Farm)
          .update({ id: u.id }, { landCertStatus: u.status });
      const created = await this.recordProposals(f.id, differences, m);
      sum.proposals += created;
      if (Object.keys(set).length || farmUpdates.length || created) {
        const old = Object.fromEntries(
          Object.keys(set).map((k) => [k, (f as any)[k]]),
        );
        await this.audit.record(
          null,
          "FARMER_REVERIFIED",
          f.id,
          {
            old,
            new: set,
            farms: farmUpdates,
            proposals: created,
          },
          { source: user ? "API" : "SYSTEM", unitId: f.adminUnitId },
          m,
        );
      }
      const link = `/farmers/${f.id}`;
      if (verified.length && f.daUserId) {
        await this.notifications.notify(
          {
            userId: f.daUserId,
            title: "Farmer verified",
            message: `${f.name} (${f.id}): ${verified.join(", ")} now verified`,
            link,
          },
          m,
        );
      }
      if (failed.length) {
        const message = `${f.name} (${f.id}) needs follow-up: ${failed.join("; ")}`;
        if (f.daUserId)
          await this.notifications.notify(
            { userId: f.daUserId, title: "Farmer check failed", message, link },
            m,
          );
        await this.notifications.notify(
          {
            role: "KEBELE",
            unitId: f.adminUnitId,
            title: "Farmer check failed",
            message,
            link,
          },
          m,
        );
      }
      if (created) {
        await this.notifications.notify(
          {
            role: "KEBELE",
            unitId: f.adminUnitId,
            title: "Farmer details changed in a national registry",
            message: `${f.name} (${f.id}): ${created} change(s) to review`,
            link: "/farmers/verification",
          },
          m,
        );
      }
    });
  }

  private async recordProposals(
    farmerId: string,
    differences: Array<Difference & { source: ChangeSource }>,
    m: EntityManager,
  ): Promise<number> {
    const repo = m.getRepository(FarmerChangeProposal);
    const pending = await repo.find({ where: { farmerId, status: "PENDING" } });
    let created = 0;
    for (const d of differences) {
      const open = pending.find(
        (p) => p.field === d.field && p.source === d.source,
      );
      if (open && open.proposedValue === d.proposed) continue;
      if (open)
        await repo.update(
          { id: open.id },
          { status: "SUPERSEDED", decidedAt: new Date() },
        );
      await repo.insert({
        farmerId,
        source: d.source,
        field: d.field,
        currentValue: d.current,
        proposedValue: d.proposed,
        status: "PENDING",
      });
      created++;
    }
    const sources = new Set(differences.map((d) => d.source));
    for (const p of pending) {
      if (
        !differences.some(
          (d) => d.field === p.field && d.source === p.source,
        ) &&
        sources.has(p.source)
      ) {
        await repo.update(
          { id: p.id },
          { status: "SUPERSEDED", decidedAt: new Date() },
        );
      }
    }
    return created;
  }


  private view(
    p: FarmerChangeProposal,
    f: { name: string; kebele: string },
  ): ChangeProposalDto {
    return {
      id: p.id,
      farmerId: p.farmerId,
      farmerName: f.name,
      kebele: f.kebele,
      source: p.source,
      field: p.field,
      currentValue: p.currentValue,
      proposedValue: p.proposedValue,
      status: p.status,
      createdAt: stamp(p.createdAt),
      decidedBy: p.decidedBy,
      decidedAt: stamp(p.decidedAt),
      decisionComment: p.decisionComment,
    };
  }

  async changes(
    user: AuthUser,
    q: ChangesQueryDto,
  ): Promise<ChangeProposalDto[]> {
    const scope = await this.unitFilter(user, q.unitId);
    const rows = await this.proposals
      .createQueryBuilder("c")
      .innerJoin(Farmer, "f", "f.id = c.farmerId AND f.deleted = false")
      .addSelect(["f.name", "f.kebele"])
      .where("c.status = :status", { status: q.status ?? "PENDING" })
      .andWhere(scope.sql, scope.params)
      .orderBy("c.createdAt", "DESC")
      .addOrderBy("c.id", "DESC")
      .take(1000)
      .getRawAndEntities();
    return rows.entities.map((p, i) =>
      this.view(p, { name: rows.raw[i].f_name, kebele: rows.raw[i].f_kebele }),
    );
  }

  async changesOf(
    user: AuthUser,
    farmerId: string,
  ): Promise<ChangeProposalDto[]> {
    const f = await this.farmers.scopedRow(user, farmerId);
    const rows = await this.proposals.find({
      where: { farmerId: f.id },
      order: { createdAt: "DESC", id: "DESC" },
      take: 100,
    });
    return rows.map((p) => this.view(p, f));
  }

  async decide(
    user: AuthUser,
    farmerId: string,
    proposalId: number,
    dto: ChangeDecisionDto,
    ctx: RequestContext,
  ): Promise<ChangeProposalDto> {
    const f = await this.farmers.scopedRow(user, farmerId);
    return this.ds.transaction(async (m) => {
      const p = await m.getRepository(FarmerChangeProposal).findOne({
        where: { id: proposalId, farmerId: f.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!p) throw Errors.notFound("Change proposal");
      if (p.status !== "PENDING")
        throw Errors.conflict(
          `This change was already ${p.status.toLowerCase()}`,
        );
      const now = new Date();
      if (dto.accept) {
        const field = p.field as ChangeField;
        const current = await m
          .getRepository(Farmer)
          .findOneByOrFail({ id: f.id });
        const set: Record<string, unknown> = { [field]: p.proposedValue };
        if (["firstName", "middleName", "lastName"].includes(field)) {
          const parts = {
            firstName: current.firstName,
            middleName: current.middleName,
            lastName: current.lastName,
            [field]: p.proposedValue,
          };
          set.name = nameOf(parts.firstName, parts.middleName, parts.lastName);
        }
        await m
          .createQueryBuilder()
          .update(Farmer)
          .set(set as any)
          .where("id = :id", { id: f.id })
          .execute();
        await this.audit.record(
          user,
          "FARMER_CHANGE_ACCEPTED",
          f.id,
          {
            proposalId: p.id,
            source: p.source,
            comment: dto.comment ?? null,
            old: {
              [field]: (current as any)[field],
              ...(set.name ? { name: current.name } : {}),
            },
            new: set,
          },
          { ...ctx, unitId: f.adminUnitId },
          m,
        );
      } else {
        await this.audit.record(
          user,
          "FARMER_CHANGE_REJECTED",
          f.id,
          {
            proposalId: p.id,
            source: p.source,
            field: p.field,
            proposedValue: p.proposedValue,
            comment: dto.comment ?? null,
          },
          { ...ctx, unitId: f.adminUnitId },
          m,
        );
      }
      await m.getRepository(FarmerChangeProposal).update(
        { id: p.id },
        {
          status: dto.accept ? "ACCEPTED" : "REJECTED",
          decidedBy: user.id,
          decidedAt: now,
          decisionComment: dto.comment ?? null,
        },
      );
      const name =
        dto.accept && ["firstName", "middleName", "lastName"].includes(p.field)
          ? (await m.getRepository(Farmer).findOneByOrFail({ id: f.id })).name
          : f.name;
      return this.view(
        {
          ...p,
          status: dto.accept ? "ACCEPTED" : "REJECTED",
          decidedBy: user.id,
          decidedAt: now,
          decisionComment: dto.comment ?? null,
        },
        { name, kebele: f.kebele },
      );
    });
  }


  async issues(
    user: AuthUser,
    unitId?: string,
  ): Promise<VerificationIssueDto[]> {
    const scope = await this.unitFilter(user, unitId);
    const rows: Array<Record<string, any>> = await this.farmerRepo
      .createQueryBuilder("f")
      .select([
        "f.id AS id",
        "f.name AS name",
        "f.kebele AS kebele",
        'f.adminUnitId AS "adminUnitId"',
        'f.faydaId AS "faydaId"',
        'f.faydaStatus AS "faydaStatus"',
        'f.atiStatus AS "atiStatus"',
        'f.registryCheckedAt AS "checkedAt"',
      ])
      .addSelect(
        `(SELECT count(*) FROM farms p WHERE p.farmer_id = f.id AND p.active AND p.land_cert_status = 'PENDING')`,
        "landPending",
      )
      .addSelect(
        `(SELECT count(*) FROM farms p WHERE p.farmer_id = f.id AND p.active AND p.land_cert_status = 'NOT_FOUND')`,
        "landNotFound",
      )
      .addSelect(
        `(SELECT count(*) FROM farmer_change_proposals c WHERE c.farmer_id = f.id AND c.status = 'PENDING')`,
        "changes",
      )
      .where("f.deleted = false")
      .andWhere(scope.sql, scope.params)
      .orderBy("f.id", "ASC")
      .getRawMany();
    const out: VerificationIssueDto[] = [];
    for (const r of rows) {
      const issues = [
        ...(r.faydaId && r.faydaStatus === PENDING_FAYDA
          ? ["FAYDA_PENDING"]
          : []),
        ...(r.faydaStatus === FAILED_FAYDA ? ["FAYDA_FAILED"] : []),
        ...(Number(r.landPending) ? ["LAND_PENDING"] : []),
        ...(Number(r.landNotFound) ? ["LAND_NOT_FOUND"] : []),
        ...(r.atiStatus === "PENDING" ? ["ATI_PENDING"] : []),
        ...(r.atiStatus === "NOT_CHECKED" ? ["ATI_NOT_CHECKED"] : []),
        ...(r.atiStatus === "CONFLICT" ? ["ATI_CONFLICT"] : []),
        ...(Number(r.changes) ? ["CHANGES_TO_REVIEW"] : []),
      ];
      if (issues.length)
        out.push({
          farmerId: r.id,
          name: r.name,
          kebele: r.kebele,
          adminUnitId: r.adminUnitId,
          issues,
          checkedAt: stamp(r.checkedAt),
        });
    }
    return out;
  }

  async report(user: AuthUser, unitId?: string): Promise<ReconciliationDto> {
    const units = this.hierarchy.adminUnits;
    const root = unitId
      ? await units.byId(unitId)
      : isNational(user)
        ? await units.byId(COUNTRY_UNIT_ID)
        : user.adminUnitId
          ? await units.byId(user.adminUnitId)
          : null;
    if (!root)
      throw Errors.forbidden("Your account is not placed on the unit tree");
    if (!isNational(user))
      assertInScope(user, (await units.unitRef(root))!, "unit");
    const children = await units.children(root.id);
    const groups = children.length ? children : [root];
    const counts = await this.ds.query(
      `SELECT g.id AS unit_id,
              count(f.id)::int AS farmers,
              count(f.id) FILTER (WHERE f.fayda_status = 'VERIFIED_ACTIVE')::int AS fayda_verified,
              count(f.id) FILTER (WHERE f.fayda_status = $2)::int AS fayda_pending,
              count(f.id) FILTER (WHERE f.fayda_status = $3)::int AS fayda_failed,
              count(f.id) FILTER (WHERE f.ati_status = 'LINKED')::int AS ati_linked,
              count(f.id) FILTER (WHERE f.ati_status = 'NOT_FOUND')::int AS ati_not_found,
              count(f.id) FILTER (WHERE f.ati_status = 'PENDING')::int AS ati_pending,
              count(f.id) FILTER (WHERE f.ati_status = 'NOT_CHECKED')::int AS ati_not_checked,
              count(f.id) FILTER (WHERE f.ati_status = 'CONFLICT')::int AS ati_conflict,
              coalesce(sum((SELECT count(*) FROM farmer_change_proposals c WHERE c.farmer_id = f.id AND c.status = 'PENDING')), 0)::int AS changes
         FROM admin_units g
         LEFT JOIN admin_units u ON u.path <@ g.path
         LEFT JOIN farmers f ON f.admin_unit_id = u.id AND NOT f.deleted
        WHERE g.id = ANY($1)
        GROUP BY g.id`,
      [groups.map((g) => g.id), PENDING_FAYDA, FAILED_FAYDA],
    );
    const land = await this.ds.query(
      `SELECT g.id AS unit_id, count(p.id)::int AS farms,
              count(p.id) FILTER (WHERE p.land_cert_status = 'VERIFIED')::int AS land_verified,
              count(p.id) FILTER (WHERE p.land_cert_status = 'PENDING')::int AS land_pending,
              count(p.id) FILTER (WHERE p.land_cert_status = 'NOT_FOUND')::int AS land_not_found
         FROM admin_units g
         LEFT JOIN admin_units u ON u.path <@ g.path
         LEFT JOIN farmers f ON f.admin_unit_id = u.id AND NOT f.deleted
         LEFT JOIN farms p ON p.farmer_id = f.id AND p.active
        WHERE g.id = ANY($1)
        GROUP BY g.id`,
      [groups.map((g) => g.id)],
    );
    const by = (rows: any[]) => new Map(rows.map((r) => [r.unit_id, r]));
    const c = by(counts);
    const l = by(land);
    const rows: ReconciliationRowDto[] = groups.map((g) => {
      const a = c.get(g.id) ?? {};
      const b = l.get(g.id) ?? {};
      return {
        unitId: g.id,
        name: g.name,
        type: g.type,
        farmers: a.farmers ?? 0,
        faydaVerified: a.fayda_verified ?? 0,
        faydaPending: a.fayda_pending ?? 0,
        faydaFailed: a.fayda_failed ?? 0,
        farms: b.farms ?? 0,
        landVerified: b.land_verified ?? 0,
        landPending: b.land_pending ?? 0,
        landNotFound: b.land_not_found ?? 0,
        atiLinked: a.ati_linked ?? 0,
        atiNotFound: a.ati_not_found ?? 0,
        atiPending: a.ati_pending ?? 0,
        atiNotChecked: a.ati_not_checked ?? 0,
        atiConflict: a.ati_conflict ?? 0,
        changesToReview: a.changes ?? 0,
      };
    });
    const totals = Object.fromEntries(
      COUNT_KEYS.map((k) => [k, rows.reduce((s, r) => s + r[k], 0)]),
    ) as unknown as ReconciliationCountsDto;
    return { unitId: root.id, unitName: root.name, rows, totals };
  }

  async exportReport(
    user: AuthUser,
    unitId: string | undefined,
    format: "csv" | "xlsx",
    ctx: RequestContext,
  ) {
    const r = await this.report(user, unitId);
    const headers = ["Unit", "Type", ...COUNTS.map(([, title]) => title)];
    const lines = [
      ...r.rows.map((x) => [x.name, x.type, ...COUNT_KEYS.map((k) => x[k])]),
      ["Total", "", ...COUNT_KEYS.map((k) => r.totals[k])],
    ];
    await this.audit.record(
      user,
      "DATA_EXPORT",
      r.unitId,
      { export: "FARMER_RECONCILIATION", format, rows: r.rows.length },
      { ...ctx, unitId: r.unitId },
    );
    const name = `efmis-farmer-reconciliation-${r.unitId}`;
    if (format === "xlsx") {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Reconciliation");
      ws.addRow([`Farmer registry reconciliation — ${r.unitName}`]);
      ws.addRow([`Generated ${stamp(new Date())}`]);
      ws.addRow([]);
      ws.addRow(headers).font = { bold: true };
      for (const line of lines) ws.addRow(line);
      ws.columns.forEach((col) => (col.width = 16));
      return {
        body: Buffer.from(await wb.xlsx.writeBuffer()),
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileName: `${name}.xlsx`,
      };
    }
    return {
      body: Buffer.from(toCsv(headers, lines)),
      type: "text/csv; charset=utf-8",
      fileName: `${name}.csv`,
    };
  }

  async syncOfflineBundle(
    user: AuthUser,
    bundle: SyncFarmersDto,
    ctx: RequestContext,
  ): Promise<{
    syncedAt: string;
    deviceId: string;
    summary: Record<string, number>;
    results: any[];
  }> {
    const results: any[] = [];
    const mobile: RequestContext = { ...ctx, source: "MOBILE" };

    if (bundle.records && bundle.records.length > 0) {
      const recordsRes = await this.farmers.sync(
        user,
        { deviceId: bundle.deviceId, records: bundle.records },
        bundle.records.map((r) => r.data),
        ctx,
      );
      if (recordsRes?.results) {
        results.push(...recordsRes.results);
      }
    }

    const linesBySub = new Map<string, any[]>();
    for (const line of bundle.demandLines || []) {
      const key = line.submissionId || line.submissionClientUuid;
      if (key) {
        if (!linesBySub.has(key)) linesBySub.set(key, []);
        linesBySub.get(key)!.push(line);
      }
    }

    const submissions = bundle.demandSubmissions || [];
    for (const sub of submissions) {
      const clientUuid =
        sub.clientUuid ||
        sub.id ||
        `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const base = {
        clientUuid,
        operation: "DEMAND_SUBMISSION",
        farmerId: sub.farmerId,
      };

      try {
        const farmer = await this.farmerRepo.findOne({
          where: { id: sub.farmerId, deleted: false },
        });
        if (!farmer) {
          results.push({
            ...base,
            status: "FAILED",
            error: "Farmer not found",
          });
          continue;
        }

        const unitRef = await this.hierarchy.adminUnits.unitRef(
          farmer.adminUnitId,
        );
        if (unitRef) assertInScope(user, unitRef, "farmer demand sync");

        let season: Season | null = null;
        if (sub.seasonId) {
          season = await this.ds.getRepository(Season).findOne({
            where: [{ id: sub.seasonId }, { name: sub.seasonId }],
          });
        }
        if (!season) {
          season = await this.ds
            .getRepository(Season)
            .findOne({ where: { isCurrent: true } });
        }
        if (!season) {
          season = await this.ds
            .getRepository(Season)
            .findOne({ where: { status: "OPEN" } });
        }
        if (!season) {
          season = await this.ds
            .getRepository(Season)
            .findOne({ order: { startsOn: "DESC" } });
        }
        if (!season) {
          results.push({
            ...base,
            status: "FAILED",
            error: "No active agricultural season found",
          });
          continue;
        }

        const lines =
          sub.lines && sub.lines.length > 0
            ? sub.lines
            : linesBySub.get(sub.id || "") || linesBySub.get(clientUuid) || [];

        const subRepo = this.ds.getRepository(DemandSubmission);
        const existing = await subRepo.findOne({
          where: { farmerId: farmer.id, seasonId: season.id },
          relations: ["lines"],
        });

        if (existing) {
          if (existing.status === "KEBELE_APPROVED") {
            await this.audit.record(
              user,
              "SYNC_CONFLICT_SERVER_WINS",
              existing.id,
              {
                deviceId: bundle.deviceId,
                reason: `Server demand submission is already ${existing.status}`,
              },
              { ...mobile, unitId: farmer.adminUnitId },
            );
            results.push({
              ...base,
              seasonId: season.id,
              submissionId: existing.id,
              status: "CONFLICT_SERVER_WINS",
              error: `Server demand submission is already ${existing.status}`,
            });
            continue;
          }

          if (sub.clientUpdatedAt) {
            const clientAt = parseStamp(sub.clientUpdatedAt);
            if (existing.updatedAt && existing.updatedAt > clientAt) {
              await this.audit.record(
                user,
                "SYNC_CONFLICT_SERVER_WINS",
                existing.id,
                {
                  deviceId: bundle.deviceId,
                  clientUpdatedAt: sub.clientUpdatedAt,
                  serverUpdatedAt: stamp(existing.updatedAt),
                },
                { ...mobile, unitId: farmer.adminUnitId },
              );
              results.push({
                ...base,
                seasonId: season.id,
                submissionId: existing.id,
                status: "CONFLICT_SERVER_WINS",
                error: "Server record has more recent updates",
              });
              continue;
            }
          }
        }

        if (!this.demandService) {
          results.push({
            ...base,
            status: "FAILED",
            error: "DemandService not available",
          });
          continue;
        }

        const saved = await this.demandService.createOrUpdate(user, {
          farmerId: farmer.id,
          seasonId: season.id,
          status: (sub.status as any) || "PENDING_KEBELE_REVIEW",
          notes: sub.notes,
          // The server works out the recommendation itself: a number from the phone may be an offline estimate.
          lines: lines.map((l) => ({
            fertilizerType: l.fertilizerType,
            requestedQtl: Number(l.requestedQtl) || 0,
          })),
        });
        const warnings = recommendationChanges(lines, saved.lines ?? []);

        await this.audit.record(
          user,
          existing
            ? "DEMAND_UPDATED_OFFLINE_SYNC"
            : "DEMAND_CREATED_OFFLINE_SYNC",
          saved.id,
          {
            deviceId: bundle.deviceId,
            seasonId: season.id,
            linesCount: lines.length,
          },
          { ...mobile, unitId: farmer.adminUnitId },
        );

        results.push({
          ...base,
          seasonId: season.id,
          submissionId: saved.id,
          status: existing ? "UPDATED" : "CREATED",
          ...(warnings.length ? { warnings } : {}),
        });
      } catch (err: any) {
        results.push({
          ...base,
          status: "FAILED",
          error: err?.message || "Sync failed",
        });
      }
    }

    const summary = results.reduce(
      (s: Record<string, number>, x) => ({
        ...s,
        [x.status]: (s[x.status] || 0) + 1,
      }),
      {},
    );

    return {
      syncedAt: nowStamp(),
      deviceId: bundle.deviceId,
      summary,
      results,
    };
  }
}
