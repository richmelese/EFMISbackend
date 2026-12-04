import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Role } from '../../../common/constants/permissions';
import { AuthUser, RequestContext } from '../../../common/types/auth-user';
import { Errors } from '../../../common/utils/errors';
import { pageParams } from '../../../common/utils/pagination';
import { applySearch } from '../../../common/utils/query-filters';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';
import { Driver } from '../drivers/entities/driver.entities';
import { CreateStaffDto, ListStaffQueryDto, UpdateStaffDto } from './dto/staff.dto';

/** The only roles a LOGISTICS_MANAGER may manage here. Everything else is 403. */
export const STAFF_ROLES: string[] = [Role.DISPATCHER, Role.FLEET_MANAGER, Role.WAREHOUSE_OPERATOR, Role.DRIVER];

@Injectable()
export class LogisticsStaffService {
  constructor(@InjectDataSource() private readonly ds: DataSource, private readonly users: UsersService) {}

  private assertStaffRole(role: string | undefined | null) {
    if (!role || !STAFF_ROLES.includes(role)) throw Errors.forbidden(`Logistics managers can only manage ${STAFF_ROLES.join(', ')} accounts`);
  }

  private async target(id: string): Promise<User> {
    const u = await this.users.repo.findOne({ where: { id } });
    if (!u) throw Errors.notFound('User');
    this.assertStaffRole(u.role);
    return u;
  }

  private async warehouse(id: string) {
    const [w] = await this.ds.query('SELECT id, code, name, region_id AS "regionId" FROM warehouses WHERE id = $1', [id]);
    if (!w) throw Errors.unprocessable('Unknown warehouse', { field: 'warehouseId' });
    return w as { id: string; code: string; name: string; regionId: string | null };
  }

  /** Users + warehouse and linked-driver details for the list / detail views. */
  private async decorate(rows: User[]) {
    const roles = new Map((await this.users.roles.find()).map(r => [r.id, r]));
    const whIds = [...new Set(rows.map(r => r.warehouseId).filter(Boolean))] as string[];
    const warehouses: Array<{ id: string; code: string; name: string }> = whIds.length
      ? await this.ds.query('SELECT id, code, name FROM warehouses WHERE id = ANY($1::uuid[])', [whIds]) : [];
    const drivers = rows.length
      ? await this.ds.getRepository(Driver).createQueryBuilder('d').where('d.userId IN (:...ids)', { ids: rows.map(r => r.id) }).getMany() : [];
    return rows.map(u => {
      const w = warehouses.find(x => x.id === u.warehouseId);
      const d = drivers.find(x => x.userId === u.id);
      return {
        ...this.users.toFrontend(u, roles.get(u.role)),
        warehouse: w ? { id: w.id, code: w.code, name: w.name } : null,
        driver: d ? { id: d.id, name: `${d.firstName} ${d.lastName}`, employeeNumber: d.employeeNumber } : null
      };
    });
  }

  async list(q: ListStaffQueryDto) {
    const { page, pageSize, skip, take } = pageParams(q);
    const qb = this.users.repo.createQueryBuilder('u');
    if (q.role) {
      this.assertStaffRole(q.role);
      qb.andWhere('u.role = :role', { role: q.role });
    } else qb.andWhere('u.role IN (:...roles)', { roles: STAFF_ROLES });
    if (q.active) qb.andWhere('u.active = :active', { active: q.active === 'true' });
    if (q.warehouseId) qb.andWhere('u.warehouseId = :wh', { wh: q.warehouseId });
    applySearch(qb, ['u.fullName', 'u.email', 'u.phone'], q.q);
    const [rows, total] = await qb.orderBy('u.active', 'DESC').addOrderBy('u.fullName', 'ASC').skip(skip).take(take).getManyAndCount();
    return { items: await this.decorate(rows), total, page, pageSize };
  }

  private async linkDriver(userId: string, driverId: string | null) {
    await this.ds.transaction(async m => {
      const repo = m.getRepository(Driver);
      await repo.update({ userId }, { userId: null });
      if (driverId) await repo.update({ id: driverId }, { userId });
    });
  }

  private async assertLinkable(driverId: string, exceptUserId?: string) {
    const d = await this.ds.getRepository(Driver).findOne({ where: { id: driverId } });
    if (!d) throw Errors.unprocessable('Driver profile not found', { field: 'driverId' });
    if (d.userId && d.userId !== exceptUserId) throw Errors.conflict('That driver profile already has a login account', { field: 'driverId' });
  }

  async create(dto: CreateStaffDto, actor: AuthUser, ctx: RequestContext) {
    this.assertStaffRole(dto.role);
    let warehouseId: string | undefined;
    let regionId: string | undefined;
    if (dto.role === Role.WAREHOUSE_OPERATOR) {
      if (!dto.warehouseId) throw Errors.unprocessable('Select the warehouse this storekeeper works at', { field: 'warehouseId' });
      const w = await this.warehouse(dto.warehouseId);
      warehouseId = w.id;
      regionId = w.regionId ?? undefined;
    }
    if (dto.driverId) {
      if (dto.role !== Role.DRIVER) throw Errors.unprocessable('Only DRIVER accounts can be linked to a driver profile', { field: 'driverId' });
      await this.assertLinkable(dto.driverId);
    }
    const res = await this.users.create({
      name: dto.name, email: dto.email, phone: dto.phone, role: dto.role, title: dto.title, password: dto.password, pin: dto.pin, warehouseId, regionId
    }, actor, ctx);
    if (dto.driverId) await this.linkDriver(res.user.id, dto.driverId);
    const [view] = await this.decorate([await this.users.repo.findOneOrFail({ where: { id: res.user.id } })]);
    return { ...res, user: view };
  }

  async update(id: string, dto: UpdateStaffDto, actor: AuthUser, ctx: RequestContext) {
    const current = await this.target(id);
    if (dto.role !== undefined) this.assertStaffRole(dto.role);
    const role = dto.role ?? current.role;
    const body: Record<string, unknown> = { name: dto.name, email: dto.email, phone: dto.phone, title: dto.title, role: dto.role };
    if (role === Role.WAREHOUSE_OPERATOR) {
      const warehouseId = dto.warehouseId ?? current.warehouseId;
      if (!warehouseId) throw Errors.unprocessable('Select the warehouse this storekeeper works at', { field: 'warehouseId' });
      const w = await this.warehouse(warehouseId);
      Object.assign(body, { warehouseId: w.id, regionId: w.regionId });
    } else if (current.warehouseId || dto.role !== undefined) {
      Object.assign(body, { warehouseId: null, regionId: null });
    }
    if (dto.driverId !== undefined && dto.driverId) {
      if (role !== Role.DRIVER) throw Errors.unprocessable('Only DRIVER accounts can be linked to a driver profile', { field: 'driverId' });
      await this.assertLinkable(dto.driverId, id);
    }
    await this.users.update(id, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as never, actor, ctx);
    if (dto.driverId !== undefined) await this.linkDriver(id, dto.driverId);
    else if (role !== Role.DRIVER) await this.ds.getRepository(Driver).update({ userId: id }, { userId: null });
    const [view] = await this.decorate([await this.users.repo.findOneOrFail({ where: { id } })]);
    return view;
  }

  async deactivate(id: string, reason: string, actor: AuthUser, ctx: RequestContext) {
    await this.target(id);
    return this.users.deactivate(id, reason, actor, ctx);
  }

  async reactivate(id: string, actor: AuthUser, ctx: RequestContext) {
    await this.target(id);
    return this.users.reactivate(id, actor, ctx);
  }

  async resetPassword(id: string, temporaryPassword: string | undefined, actor: AuthUser, ctx: RequestContext) {
    await this.target(id);
    return this.users.resetPassword(id, { temporaryPassword }, actor, ctx);
  }
}
