import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { assertInScope, assertUnitVisible, isNational, UnitRef } from '../../common/utils/scope';
import { AdminUnit } from './entities/admin-unit.entity';
import { AdminUnitDetailDto, AdminUnitDto, AdminUnitTreeDto, MyBoundaryDto } from './dto/admin-unit.dto';
import { COUNTRY_UNIT_ID } from './admin-unit-backfill';

const CHAIN_KEY: Partial<Record<AdminUnit['type'], keyof UnitRef>> = { REGION: 'regionId', ZONE: 'zoneId', WOREDA: 'woredaId', KEBELE: 'kebeleId' };

@Injectable()
export class AdminUnitsService {
  private readonly paths = new Map<string, string | null>();

  constructor(@InjectRepository(AdminUnit) readonly repo: Repository<AdminUnit>) {}

  private r(m?: EntityManager) {
    return m ? m.getRepository(AdminUnit) : this.repo;
  }

  invalidate(): void {
    this.paths.clear();
  }

  async pathOf(id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    if (!this.paths.has(id)) this.paths.set(id, (await this.repo.findOne({ where: { id }, select: { id: true, path: true } }))?.path ?? null);
    return this.paths.get(id)!;
  }

  findById(id: string, m?: EntityManager): Promise<AdminUnit | null> {
    return this.r(m).findOne({ where: { id } });
  }

  async byId(id: string, m?: EntityManager): Promise<AdminUnit> {
    const u = await this.findById(id, m);
    if (!u) throw Errors.notFound(`Administrative unit ${id} not found`);
    return u;
  }

  async ancestors(unit: AdminUnit, m?: EntityManager): Promise<AdminUnit[]> {
    return this.r(m)
      .createQueryBuilder('a')
      .where('a.path @> CAST(:path AS ltree) AND a.id <> :id', { path: unit.path, id: unit.id })
      .orderBy('nlevel(a.path)', 'ASC')
      .getMany();
  }

  children(parentId: string, m?: EntityManager): Promise<AdminUnit[]> {
    return this.r(m).find({ where: { parentId }, order: { sort: 'ASC', name: 'ASC' } });
  }

  /** Children that are in use: a deactivated zone or woreda takes no part in review, totals or analysis. */
  activeChildren(parentId: string, m?: EntityManager): Promise<AdminUnit[]> {
    return this.r(m).find({ where: { parentId, active: true }, order: { sort: 'ASC', name: 'ASC' } });
  }

  subtree(unit: AdminUnit, m?: EntityManager): Promise<AdminUnit[]> {
    return this.r(m)
      .createQueryBuilder('a')
      .where('a.path <@ CAST(:path AS ltree)', { path: unit.path })
      .orderBy('nlevel(a.path)', 'ASC')
      .addOrderBy('a.sort', 'ASC')
      .addOrderBy('a.name', 'ASC')
      .getMany();
  }

  async unitRef(idOrUnit: string | AdminUnit, m?: EntityManager): Promise<UnitRef | null> {
    const unit = typeof idOrUnit === 'string' ? await this.findById(idOrUnit, m) : idOrUnit;
    if (!unit) return null;
    const ref: UnitRef = { path: unit.path };
    for (const u of [...(await this.ancestors(unit, m)), unit]) {
      const key = CHAIN_KEY[u.type];
      if (key) (ref as Record<string, unknown>)[key] = u.id;
    }
    return ref;
  }

  async rootFor(user: AuthUser): Promise<AdminUnit | null> {
    if (isNational(user)) return this.findById(COUNTRY_UNIT_ID);
    return user.adminUnitId ? this.findById(user.adminUnitId) : null;
  }

  async tree(user: AuthUser): Promise<AdminUnitTreeDto[]> {
    const root = await this.rootFor(user);
    if (!root) return [];
    const nodes = new Map<string, AdminUnitTreeDto>();
    const roots: AdminUnitTreeDto[] = [];
    for (const u of await this.subtree(root)) {
      const node: AdminUnitTreeDto = { ...this.toDto(u), children: [] };
      nodes.set(u.id, node);
      const parent = u.id === root.id ? undefined : nodes.get(u.parentId!);
      (parent ? parent.children : roots).push(node);
    }
    if (root.type === 'UNION' && nodes.has(root.id)) {
      const linked = await this.repo.find({ where: { type: 'PC', unionId: root.id, active: true }, order: { sort: 'ASC', name: 'ASC' } });
      const rootNode = nodes.get(root.id)!;
      for (const pc of linked) {
        if (!nodes.has(pc.id)) rootNode.children.push({ ...this.toDto(pc), children: [] });
      }
    }
    return roots;
  }

  /** The outline the user's maps are limited to: the closest unit at or above theirs that has one. National roles are not limited. */
  async myBoundary(user: AuthUser): Promise<MyBoundaryDto> {
    if (isNational(user) || !user.adminUnitId) return { boundary: null };
    const [row] = (await this.repo.manager.query(
      `SELECT b.unit_id, a.name, b.geometry, b.min_lng, b.min_lat, b.max_lng, b.max_lat
       FROM admin_unit_boundaries b JOIN admin_units a ON a.id = b.unit_id
       WHERE a.path @> (SELECT path FROM admin_units WHERE id = $1)
       ORDER BY nlevel(a.path) DESC LIMIT 1`,
      [user.adminUnitId]
    )) as Array<{ unit_id: string; name: string; geometry: Record<string, unknown>; min_lng: number; min_lat: number; max_lng: number; max_lat: number }>;
    if (!row) return { boundary: null };
    return { boundary: { unitId: row.unit_id, unitName: row.name, bbox: [row.min_lng, row.min_lat, row.max_lng, row.max_lat], geometry: row.geometry } };
  }

  async detail(user: AuthUser, id: string): Promise<AdminUnitDetailDto> {
    const unit = await this.byId(id);
    const ref = (await this.unitRef(unit))!;
    assertUnitVisible(user, ref);
    const childCount = await this.repo.count({ where: { parentId: id } });
    return { ...this.toDto(unit), ancestors: (await this.ancestors(unit)).map(a => this.toDto(a)), childCount };
  }

  async childrenFor(user: AuthUser, id: string): Promise<AdminUnitDto[]> {
    const ref = await this.unitRef(id);
    if (!ref) throw Errors.notFound(`Administrative unit ${id} not found`);
    assertInScope(user, ref, 'unit');
    return (await this.children(id)).map(u => this.toDto(u));
  }

  async byIds(ids: string[], m?: EntityManager): Promise<AdminUnit[]> {
    return ids.length ? this.r(m).find({ where: { id: In(ids) } }) : [];
  }

  toDto(u: AdminUnit): AdminUnitDto {
    return { id: u.id, type: u.type, code: u.code, name: u.name, nameAm: u.nameAm, nameOm: u.nameOm, parentId: u.parentId, unionId: u.unionId ?? null, path: u.path, active: u.active };
  }
}
