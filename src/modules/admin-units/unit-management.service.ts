import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, EntityManager } from "typeorm";
import { AuthUser, RequestContext } from "../../common/types/auth-user";
import { Errors } from "../../common/utils/errors";
import { shortId } from "../../common/utils/helpers";
import { assertInScope } from "../../common/utils/scope";
import { AuditService } from "../audit/audit.service";
import { AdminUnit, AdminUnitType } from "./entities/admin-unit.entity";
import { AdminUnitsService } from "./admin-units.service";
import { ltreeLabel } from "./admin-unit-backfill";
import {
  AdminUnitDto,
  CreateAdminUnitDto,
  IMPORTABLE_UNIT_TYPES,
  ImportResultDto,
  ImportRowResultDto,
  UpdateAdminUnitDto,
} from "./dto/admin-unit.dto";
import { parseCsv } from "./csv";

export const PARENT_TYPES: Record<AdminUnitType, readonly AdminUnitType[]> = {
  COUNTRY: [],
  REGION: ["COUNTRY"],
  CITY_ADMIN: ["COUNTRY"],
  ZONE: ["REGION"],
  SPECIAL_WOREDA: ["REGION"],
  WOREDA: ["ZONE", "CITY_ADMIN"],
  KEBELE: ["WOREDA", "SPECIAL_WOREDA"],
  UNION: ["REGION", "ZONE", "WOREDA", "SPECIAL_WOREDA", "CITY_ADMIN"],
  PC: ["UNION", "WOREDA", "KEBELE", "SPECIAL_WOREDA"],
};

const ID_PREFIX: Record<AdminUnitType, string> = {
  COUNTRY: "ET",
  REGION: "REG",
  CITY_ADMIN: "CITY",
  ZONE: "ZONE",
  SPECIAL_WOREDA: "SPW",
  WOREDA: "WOR",
  KEBELE: "KEB",
  UNION: "UNI",
  PC: "PC",
};

const LEGACY: Partial<
  Record<AdminUnitType, { table: string; parentColumn: string | null }>
> = {
  REGION: { table: "regions", parentColumn: null },
  ZONE: { table: "zones", parentColumn: "region_id" },
  WOREDA: { table: "woredas", parentColumn: "zone_id" },
  KEBELE: { table: "kebeles", parentColumn: "woreda_id" },
};

const CHAIN_COLUMNS = ["region_id", "zone_id", "woreda_id", "kebele_id"];
const CHAIN_EXEMPT_TABLES = [
  "admin_units",
  "regions",
  "zones",
  "woredas",
  "kebeles",
  "users",
];

const IMPORT_MAX_ROWS = 5000;

@Injectable()
export class UnitManagementService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly units: AdminUnitsService,
    private readonly audit: AuditService,
  ) {}


  async create(
    actor: AuthUser,
    dto: CreateAdminUnitDto,
    ctx: RequestContext,
  ): Promise<AdminUnitDto> {
    const unit = await this.ds.transaction((m) =>
      this.createIn(m, actor, dto, ctx),
    );
    this.units.invalidate();
    return this.units.toDto(unit);
  }

  private async createIn(
    m: EntityManager,
    actor: AuthUser,
    dto: CreateAdminUnitDto,
    ctx: RequestContext,
  ): Promise<AdminUnit> {
    const repo = m.getRepository(AdminUnit);
    const parent = await this.units.byId(dto.parentId, m);
    await this.assertManageable(actor, parent, m, "parent unit");
    if (!parent.active)
      throw Errors.unprocessable(`${parent.name} is deactivated`, {
        field: "parentId",
      });
    this.assertParentType(dto.type, parent);
    const code = dto.code?.trim() || null;
    if (dto.type === "REGION" && !/^[A-Z]{2,4}$/.test(code ?? "")) {
      throw Errors.unprocessable(
        "A region needs a code of 2–4 capital letters",
        { field: "code" },
      );
    }
    await this.assertCodeFree(m, dto.type, code);
    const id = dto.id?.trim() || (await this.newId(m, dto.type, code));
    if (await repo.exist({ where: { id } }))
      throw Errors.conflict(`A unit with id ${id} already exists`, {
        field: "id",
      });
    const unit = repo.create({
      id,
      type: dto.type,
      code,
      name: dto.name.trim(),
      nameAm: dto.nameAm?.trim() || null,
      nameOm: dto.nameOm?.trim() || null,
      parentId: parent.id,
      unionId: dto.type === "PC" ? dto.unionId?.trim() || null : null,
      path: `${parent.path}.${ltreeLabel(id)}`,
      active: true,
      sort: dto.sort ?? 0,
    });
    await repo.insert(unit);
    if (dto.type === "UNION" && dto.linkedPcIds?.length) {
      await this.syncUnionPcs(m, id, dto.linkedPcIds);
    }
    await this.mirrorInsert(m, unit, parent);
    await this.audit.record(
      actor,
      "UNIT_CREATED",
      id,
      { new: this.units.toDto(unit) },
      { ...ctx, unitId: id },
      m,
    );
    return unit;
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateAdminUnitDto,
    ctx: RequestContext,
  ): Promise<AdminUnitDto> {
    const unit = await this.ds.transaction(async (m) => {
      const repo = m.getRepository(AdminUnit);
      const u = await this.lock(m, id);
      await this.assertManageable(actor, u, m);
      const before = this.units.toDto(u);
      if (dto.code !== undefined) {
        const code = dto.code?.trim() || null;
        if (u.type === "REGION" && !/^[A-Z]{2,4}$/.test(code ?? ""))
          throw Errors.unprocessable(
            "A region needs a code of 2–4 capital letters",
            { field: "code" },
          );
        if (code !== u.code) await this.assertCodeFree(m, u.type, code, u.id);
        u.code = code;
      }
      if (dto.name !== undefined) u.name = dto.name.trim();
      if (dto.nameAm !== undefined) u.nameAm = dto.nameAm?.trim() || null;
      if (dto.nameOm !== undefined) u.nameOm = dto.nameOm?.trim() || null;
      if (dto.sort !== undefined) u.sort = dto.sort;
      if (dto.unionId !== undefined && u.type === "PC") u.unionId = dto.unionId?.trim() || null;
      await repo.save(u);
      if (u.type === "UNION" && dto.linkedPcIds !== undefined) {
        await this.syncUnionPcs(m, u.id, dto.linkedPcIds);
      }
      await this.mirrorUpdate(m, u);
      const after = this.units.toDto(u);
      const changed = (Object.keys(after) as Array<keyof AdminUnitDto>).filter(
        (k) => after[k] !== before[k],
      );
      if (changed.length) {
        await this.audit.record(
          actor,
          "UNIT_UPDATED",
          id,
          {
            old: Object.fromEntries(changed.map((k) => [k, before[k]])),
            new: Object.fromEntries(changed.map((k) => [k, after[k]])),
          },
          { ...ctx, unitId: id },
          m,
        );
      }
      return u;
    });
    this.units.invalidate();
    return this.units.toDto(unit);
  }

  private async syncUnionPcs(m: EntityManager, unionId: string, pcIds: string[]) {
    await m.query(`UPDATE "admin_units" SET "union_id" = NULL WHERE "union_id" = $1 AND "type" = 'PC'`, [unionId]);
    const clean = [...new Set(pcIds.map((x) => x.trim()).filter(Boolean))];
    if (clean.length) {
      await m.query(`UPDATE "admin_units" SET "union_id" = $1 WHERE "id" = ANY($2) AND "type" = 'PC'`, [unionId, clean]);
    }
  }


  async deactivate(
    actor: AuthUser,
    id: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<AdminUnitDto> {
    const unit = await this.ds.transaction(async (m) => {
      const u = await this.lock(m, id);
      await this.assertManageable(actor, u, m);
      if (u.type === "COUNTRY")
        throw Errors.unprocessable("The country cannot be deactivated");
      if (u.id === actor.adminUnitId)
        throw Errors.unprocessable("You cannot deactivate your own unit");
      if (!u.active) return u;
      const [{ users }] = await m.query(
        `SELECT COUNT(*)::int AS users FROM users x JOIN admin_units xu ON xu.id = x.admin_unit_id
          WHERE x.active AND xu.path <@ CAST($1 AS ltree)`,
        [u.path],
      );
      if (users) {
        throw Errors.conflict(
          `${u.name} still has ${users} active user(s) inside it; deactivate or move them first`,
          { activeUsers: users },
        );
      }
      // Cascade: every active unit below this one is deactivated with it.
      const cascaded: Array<{ id: string }> = await m.query(
        `UPDATE admin_units SET active = false, updated_at = now()
          WHERE path <@ CAST($1 AS ltree) AND id <> $2 AND active RETURNING id`,
        [u.path, u.id],
      );
      u.active = false;
      await m.getRepository(AdminUnit).save(u);
      await this.audit.record(
        actor,
        "UNIT_DEACTIVATED",
        id,
        {
          reason,
          old: { active: true },
          new: { active: false },
          cascadedUnits: cascaded.length,
        },
        { ...ctx, unitId: id },
        m,
      );
      return u;
    });
    this.units.invalidate();
    return this.units.toDto(unit);
  }

  /**
   * Permanently delete a deactivated unit together with every unit beneath it. Refused while any
   * user is assigned inside or any record still points at one of the units; deactivate instead.
   */
  async remove(
    actor: AuthUser,
    id: string,
    ctx: RequestContext,
  ): Promise<{ id: string; deleted: true }> {
    const removed = await this.ds.transaction(async (m) => {
      const u = await this.lock(m, id);
      await this.assertManageable(actor, u, m);
      if (u.type === "COUNTRY")
        throw Errors.unprocessable("The country cannot be deleted");
      if (u.id === actor.adminUnitId)
        throw Errors.unprocessable("You cannot delete your own unit");
      if (u.active)
        throw Errors.unprocessable(
          `Deactivate ${u.name} first, then delete it`,
        );
      // The unit and everything beneath it, deepest first so children go before parents.
      const subtree: Array<{ id: string; type: AdminUnitType }> = await m.query(
        `SELECT id, type FROM admin_units WHERE path <@ CAST($1 AS ltree)
          ORDER BY nlevel(path) DESC, id FOR UPDATE`,
        [u.path],
      );
      const ids = subtree.map((r) => r.id);
      const [{ users }] = await m.query(
        `SELECT COUNT(*)::int AS users FROM users WHERE admin_unit_id = ANY($1)`,
        [ids],
      );
      if (users)
        throw Errors.conflict(
          `${users} user(s) are assigned inside ${u.name}; move or delete them first`,
          { users },
        );
      const referencedBy = await this.chainReferences(m, ids);
      if (referencedBy.length)
        throw Errors.conflict(
          `${u.name} or a unit inside it is referenced by existing records and cannot be deleted; keep it deactivated`,
          { referencedBy },
        );
      const snapshot = { ...this.units.toDto(u), deletedUnits: ids.length };
      await m.query("SAVEPOINT unit_delete");
      try {
        for (const s of subtree) {
          await m.query(`DELETE FROM admin_unit_boundaries WHERE unit_id = $1`, [s.id]);
          const legacy = LEGACY[s.type];
          if (legacy) await m.query(`DELETE FROM ${legacy.table} WHERE id = $1`, [s.id]);
          await m.query(`DELETE FROM admin_units WHERE id = $1`, [s.id]);
        }
        await m.query("RELEASE SAVEPOINT unit_delete");
      } catch (e) {
        await m.query("ROLLBACK TO SAVEPOINT unit_delete");
        if ((e as { code?: string }).code === "23503")
          throw Errors.conflict(
            `${u.name} is still referenced by other records and cannot be deleted; keep it deactivated`,
          );
        throw e;
      }
      await this.audit.record(
        actor,
        "UNIT_DELETED",
        id,
        { old: snapshot },
        { ...ctx, unitId: u.parentId ?? undefined },
        m,
      );
      return { id, deleted: true as const };
    });
    this.units.invalidate();
    return removed;
  }

  async reactivate(
    actor: AuthUser,
    id: string,
    ctx: RequestContext,
  ): Promise<AdminUnitDto> {
    const unit = await this.ds.transaction(async (m) => {
      const u = await this.lock(m, id);
      await this.assertManageable(actor, u, m);
      if (u.active) return u;
      const parent = u.parentId ? await this.units.byId(u.parentId, m) : null;
      if (parent && !parent.active)
        throw Errors.unprocessable(`Reactivate ${parent.name} first`, {
          parentId: parent.id,
        });
      u.active = true;
      await m.getRepository(AdminUnit).save(u);
      await this.audit.record(
        actor,
        "UNIT_REACTIVATED",
        id,
        { old: { active: false }, new: { active: true } },
        { ...ctx, unitId: id },
        m,
      );
      return u;
    });
    this.units.invalidate();
    return this.units.toDto(unit);
  }

  async move(
    actor: AuthUser,
    id: string,
    parentId: string,
    ctx: RequestContext,
  ): Promise<AdminUnitDto> {
    const unit = await this.ds.transaction(async (m) => {
      const u = await this.lock(m, id);
      await this.assertManageable(actor, u, m);
      if (u.type === "COUNTRY")
        throw Errors.unprocessable("The country cannot be moved");
      if (u.id === actor.adminUnitId)
        throw Errors.unprocessable("You cannot move your own unit");
      const parent = await this.units.byId(parentId, m);
      await this.assertManageable(actor, parent, m, "new parent unit");
      if (parent.id === u.parentId) return u;
      if (!parent.active)
        throw Errors.unprocessable(`${parent.name} is deactivated`, {
          field: "parentId",
        });
      if (parent.path === u.path || parent.path.startsWith(`${u.path}.`))
        throw Errors.unprocessable("A unit cannot be moved inside itself", {
          field: "parentId",
        });
      this.assertParentType(u.type, parent);
      const subtree: Array<{ id: string }> = await m.query(
        `SELECT id FROM admin_units WHERE path <@ CAST($1 AS ltree) ORDER BY id FOR UPDATE`,
        [u.path],
      );
      const ids = subtree.map((r) => r.id);
      const referencedBy = await this.chainReferences(m, ids);
      if (referencedBy.length) {
        throw Errors.conflict(
          `${u.name} cannot be moved while records keep its old region/zone/woreda/kebele chain`,
          { referencedBy },
        );
      }
      const oldPath = u.path;
      const newPath = `${parent.path}.${ltreeLabel(u.id)}`;
      await m.query(
        `UPDATE admin_units SET path = CASE WHEN path = CAST($1 AS ltree) THEN CAST($2 AS ltree)
                                            ELSE CAST($2 AS ltree) || subpath(path, nlevel(CAST($1 AS ltree))) END,
                                updated_at = now()
          WHERE path <@ CAST($1 AS ltree)`,
        [oldPath, newPath],
      );
      await m.query(`UPDATE admin_units SET parent_id = $2 WHERE id = $1`, [
        u.id,
        parent.id,
      ]);
      const legacy = LEGACY[u.type];
      if (
        legacy?.parentColumn &&
        (await this.inLegacy(m, u)) &&
        (await this.inLegacy(m, parent))
      ) {
        await m.query(
          `UPDATE ${legacy.table} SET ${legacy.parentColumn} = $2 WHERE id = $1`,
          [u.id, parent.id],
        );
      }
      await this.recomputeUserChains(m, ids);
      const from = u.parentId;
      Object.assign(u, { parentId: parent.id, path: newPath });
      await this.audit.record(
        actor,
        "UNIT_MOVED",
        id,
        {
          old: { parentId: from, path: oldPath },
          new: { parentId: parent.id, path: newPath },
          unitsMoved: ids.length,
        },
        { ...ctx, unitId: id },
        m,
      );
      return u;
    });
    this.units.invalidate();
    return this.units.toDto(unit);
  }

  private async chainReferences(
    m: EntityManager,
    ids: string[],
  ): Promise<Array<{ table: string; column: string }>> {
    const cols: Array<{ table: string; column: string }> = await m.query(
      `SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
        WHERE table_schema = current_schema() AND column_name = ANY($1) AND table_name <> ALL($2)
        ORDER BY table_name, column_name`,
      [CHAIN_COLUMNS, CHAIN_EXEMPT_TABLES],
    );
    const hits: Array<{ table: string; column: string }> = [];
    for (const c of cols) {
      const found = await m.query(
        `SELECT 1 FROM "${c.table}" WHERE "${c.column}" = ANY($1) LIMIT 1`,
        [ids],
      );
      if (found.length) hits.push(c);
    }
    return hits;
  }

  private async recomputeUserChains(m: EntityManager, unitIds: string[]) {
    const users: Array<{ id: string; unit: string }> = await m.query(
      `SELECT id, admin_unit_id AS unit FROM users WHERE admin_unit_id = ANY($1)`,
      [unitIds],
    );
    for (const x of users) {
      const ref = await this.units.unitRef(x.unit, m);
      await m.query(
        `UPDATE users SET region_id = $2, zone_id = $3, woreda_id = $4, kebele_id = $5 WHERE id = $1`,
        [
          x.id,
          ref?.regionId ?? null,
          ref?.zoneId ?? null,
          ref?.woredaId ?? null,
          ref?.kebeleId ?? null,
        ],
      );
    }
  }


  async import(
    actor: AuthUser,
    csvText: string,
    dryRun: boolean,
    ctx: RequestContext,
  ): Promise<ImportResultDto> {
    const table = parseCsv(csvText);
    if (!table.length) throw Errors.unprocessable("The file is empty");
    const header = table[0].map((h) => h.trim().toLowerCase());
    const missing = ["type", "name", "parent"].filter(
      (h) => !header.includes(h),
    );
    if (missing.length)
      throw Errors.unprocessable(`Missing column(s): ${missing.join(", ")}`, {
        expected: [
          "type",
          "name",
          "parent",
          "id",
          "code",
          "name_am",
          "name_om",
          "sort",
        ],
      });
    const body = table
      .slice(1)
      .map((cells, i) => ({ line: i + 2, cells }))
      .filter((r) => r.cells.some((c) => c.trim() !== ""));
    if (body.length > IMPORT_MAX_ROWS)
      throw Errors.unprocessable(`At most ${IMPORT_MAX_ROWS} rows per file`);
    const col = (cells: string[], name: string) => {
      const i = header.indexOf(name);
      return i >= 0 ? (cells[i] ?? "").trim() : "";
    };

    const rows: ImportRowResultDto[] = [];
    const ROLLBACK = Symbol("rollback");
    try {
      await this.ds.transaction(async (m) => {
        for (const { line, cells } of body) {
          const type = col(cells, "type").toUpperCase();
          const name = col(cells, "name");
          const row: ImportRowResultDto = {
            line,
            action: "ERROR",
            id: col(cells, "id") || null,
            type: type || null,
            name: name || null,
            message: null,
          };
          rows.push(row);
          await m.query("SAVEPOINT import_row");
          try {
            if (!(IMPORTABLE_UNIT_TYPES as readonly string[]).includes(type)) {
              throw Errors.unprocessable(
                `type must be one of ${IMPORTABLE_UNIT_TYPES.join(", ")}`,
              );
            }
            if (name.length < 2) throw Errors.unprocessable("name is required");
            const sortText = col(cells, "sort");
            const sort = sortText ? Number(sortText) : undefined;
            if (sort !== undefined && (!Number.isInteger(sort) || sort < 0))
              throw Errors.unprocessable("sort must be a whole number");
            const code = col(cells, "code") || null;
            const parent = await this.findByIdOrCode(m, col(cells, "parent"));
            const existing = row.id
              ? await m
                  .getRepository(AdminUnit)
                  .findOne({ where: { id: row.id } })
              : code
                ? await m
                    .getRepository(AdminUnit)
                    .createQueryBuilder("a")
                    .where("a.type = :type AND LOWER(a.code) = LOWER(:code)", {
                      type,
                      code,
                    })
                    .getOne()
                : null;
            const fields = {
              name,
              nameAm: col(cells, "name_am") || null,
              nameOm: col(cells, "name_om") || null,
              ...(sort !== undefined ? { sort } : {}),
            };
            if (existing) {
              if (existing.type !== type)
                throw Errors.unprocessable(
                  `${existing.id} is a ${existing.type}, not a ${type}`,
                );
              if (existing.parentId !== parent.id)
                throw Errors.unprocessable(
                  `${existing.id} sits under ${existing.parentId}; move it in the location tree instead`,
                );
              row.id = existing.id;
              const same =
                existing.name === fields.name &&
                existing.nameAm === fields.nameAm &&
                existing.nameOm === fields.nameOm &&
                (sort === undefined || existing.sort === sort);
              if (same) {
                row.action = "UNCHANGED";
              } else {
                await this.assertManageable(actor, existing, m);
                const keys = (
                  Object.keys(fields) as Array<keyof typeof fields>
                ).filter((k) => existing[k] !== fields[k]);
                const old = Object.fromEntries(
                  keys.map((k) => [k, existing[k]]),
                );
                Object.assign(existing, fields);
                await m.getRepository(AdminUnit).save(existing);
                await this.audit.record(
                  actor,
                  "UNIT_UPDATED",
                  existing.id,
                  {
                    old,
                    new: Object.fromEntries(keys.map((k) => [k, fields[k]])),
                    via: "IMPORT",
                  },
                  { ...ctx, unitId: existing.id },
                  m,
                );
                row.action = "UPDATE";
              }
            } else {
              const created = await this.createIn(
                m,
                actor,
                {
                  type: type as AdminUnitType,
                  parentId: parent.id,
                  id: row.id ?? undefined,
                  code: code ?? undefined,
                  ...fields,
                  nameAm: fields.nameAm ?? undefined,
                  nameOm: fields.nameOm ?? undefined,
                },
                ctx,
              );
              row.id = created.id;
              row.action = "CREATE";
            }
            await m.query("RELEASE SAVEPOINT import_row");
          } catch (e) {
            await m.query("ROLLBACK TO SAVEPOINT import_row");
            row.action = "ERROR";
            row.message = e instanceof Error ? e.message : String(e);
          }
        }
        const failed = rows.some((r) => r.action === "ERROR");
        if (dryRun || failed) throw ROLLBACK;
        await this.audit.record(
          actor,
          "UNITS_IMPORTED",
          null,
          {
            created: rows.filter((r) => r.action === "CREATE").map((r) => r.id),
            updated: rows.filter((r) => r.action === "UPDATE").map((r) => r.id),
          },
          ctx,
          m,
        );
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    const applied = !dryRun && !rows.some((r) => r.action === "ERROR");
    if (applied) this.units.invalidate();
    const count = (a: ImportRowResultDto["action"]) =>
      rows.filter((r) => r.action === a).length;
    return {
      dryRun,
      applied,
      created: count("CREATE"),
      updated: count("UPDATE"),
      unchanged: count("UNCHANGED"),
      errors: count("ERROR"),
      rows,
    };
  }

  private async findByIdOrCode(
    m: EntityManager,
    ref: string,
  ): Promise<AdminUnit> {
    if (!ref) throw Errors.unprocessable("parent is required");
    const byId = await m
      .getRepository(AdminUnit)
      .findOne({ where: { id: ref } });
    if (byId) return byId;
    const byCode = await m
      .getRepository(AdminUnit)
      .createQueryBuilder("a")
      .where("LOWER(a.code) = LOWER(:ref)", { ref })
      .getMany();
    if (byCode.length === 1) return byCode[0];
    throw Errors.unprocessable(
      byCode.length
        ? `parent ${ref} matches ${byCode.length} units; use the unit id`
        : `Unknown parent ${ref}`,
    );
  }


  private async lock(m: EntityManager, id: string): Promise<AdminUnit> {
    const u = await m
      .getRepository(AdminUnit)
      .findOne({ where: { id }, lock: { mode: "pessimistic_write" } });
    if (!u) throw Errors.notFound(`Administrative unit ${id} not found`);
    return u;
  }

  private async assertManageable(
    actor: AuthUser,
    unit: AdminUnit,
    m: EntityManager,
    what = "unit",
  ) {
    assertInScope(actor, await this.units.unitRef(unit, m), what);
  }

  private assertParentType(type: AdminUnitType, parent: AdminUnit) {
    const allowed = PARENT_TYPES[type];
    if (!allowed.includes(parent.type)) {
      throw Errors.unprocessable(
        `A ${type} unit cannot be placed under a ${parent.type}`,
        { field: "parentId", allowedParentTypes: allowed },
      );
    }
  }

  private async assertCodeFree(
    m: EntityManager,
    type: AdminUnitType,
    code: string | null,
    exceptId?: string,
  ) {
    if (!code) return;
    const qb = m
      .getRepository(AdminUnit)
      .createQueryBuilder("a")
      .where("a.type = :type AND LOWER(a.code) = LOWER(:code)", { type, code });
    if (exceptId) qb.andWhere("a.id <> :exceptId", { exceptId });
    const clash = await qb.getOne();
    if (clash)
      throw Errors.conflict(`Code ${code} is already used by ${clash.name}`, {
        field: "code",
        unitId: clash.id,
      });
  }

  private async newId(
    m: EntityManager,
    type: AdminUnitType,
    code: string | null,
  ): Promise<string> {
    if (code) {
      const id =
        `${ID_PREFIX[type]}-${code.toUpperCase().replace(/[^A-Z0-9_-]/g, "-")}`.slice(
          0,
          40,
        );
      if (!(await m.getRepository(AdminUnit).exist({ where: { id } })))
        return id;
    }
    return shortId(ID_PREFIX[type]);
  }

  private async inLegacy(m: EntityManager, u: AdminUnit): Promise<boolean> {
    if (u.type === "COUNTRY") return true;
    const legacy = LEGACY[u.type];
    if (!legacy) return false;
    return (
      (await m.query(`SELECT 1 FROM ${legacy.table} WHERE id = $1`, [u.id]))
        .length > 0
    );
  }

  private async mirrorInsert(
    m: EntityManager,
    u: AdminUnit,
    parent: AdminUnit,
  ) {
    const legacy = LEGACY[u.type];
    if (!legacy || !(await this.inLegacy(m, parent))) return;
    if (u.type === "REGION") {
      await m.query(
        `INSERT INTO regions (id, name, code, sort) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
        [u.id, u.name, u.code, u.sort],
      );
    } else {
      await m.query(
        `INSERT INTO ${legacy.table} (id, ${legacy.parentColumn}, name, sort) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
        [u.id, parent.id, u.name, u.sort],
      );
    }
  }

  private async mirrorUpdate(m: EntityManager, u: AdminUnit) {
    const legacy = LEGACY[u.type];
    if (!legacy) return;
    if (u.type === "REGION")
      await m.query(
        `UPDATE regions SET name = $2, code = $3, sort = $4 WHERE id = $1`,
        [u.id, u.name, u.code, u.sort],
      );
    else
      await m.query(
        `UPDATE ${legacy.table} SET name = $2, sort = $3 WHERE id = $1`,
        [u.id, u.name, u.sort],
      );
  }
}
