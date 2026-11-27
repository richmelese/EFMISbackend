import { NATIONAL_ROLES } from '../constants/permissions';
import { AdministrativeScope, AuthUser } from '../types/auth-user';
import { Errors } from './errors';

export interface UnitRef {
  regionId?: string | null;
  zoneId?: string | null;
  woredaId?: string | null;
  kebeleId?: string | null;
  path?: string | null;
}

export const isNational = (user: Pick<AuthUser, 'role'>): boolean => NATIONAL_ROLES.includes(user.role);

export function scopeUnitId(baseRole: string, s: Partial<AdministrativeScope>): string | null {
  if (['DA', 'KEBELE'].includes(baseRole) && s.kebeleId) return s.kebeleId;
  if (baseRole === 'WOREDA' && s.woredaId) return s.woredaId;
  if (baseRole === 'ZONE' && s.zoneId) return s.zoneId;
  return s.regionId ?? null;
}

export const ownUnit = (user: AuthUser): string | null => (user.adminUnitId !== undefined ? user.adminUnitId : scopeUnitId(user.role, user));

export const pathWithin = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(`${outer}.`);

export function scopeCondition(user: AuthUser, alias: string, unitColumn?: string): { sql: string; params: Record<string, unknown> } {
  if (isNational(user)) return { sql: '1=1', params: {} };
  const unitId = ownUnit(user);
  if (!unitId) return { sql: '1=0', params: {} };
  const recordUnit = unitColumn ? `${alias}.${unitColumn}` : `COALESCE(${alias}.kebeleId, ${alias}.woredaId, ${alias}.zoneId, ${alias}.regionId)`;
  return {
    sql: `${recordUnit} IN (SELECT su.id FROM admin_units su WHERE su.path <@ (SELECT sp.path FROM admin_units sp WHERE sp.id = :scopeUnitId))`,
    params: { scopeUnitId: unitId }
  };
}

export function inScope(user: AuthUser, unit: UnitRef): boolean {
  if (isNational(user)) return true;
  const own = ownUnit(user);
  if (!own) return false;
  if (unit.path && user.unitPath) return pathWithin(unit.path, user.unitPath);
  return [unit.regionId, unit.zoneId, unit.woredaId, unit.kebeleId].includes(own);
}

export function containsUserUnit(user: AuthUser, unit: UnitRef): boolean {
  if (isNational(user)) return true;
  const own = ownUnit(user);
  if (!own) return false;
  if (unit.path && user.unitPath) return pathWithin(user.unitPath, unit.path);
  const chain = [user.regionId, user.zoneId, user.woredaId, user.kebeleId];
  const deepest = unit.kebeleId || unit.woredaId || unit.zoneId || unit.regionId;
  const at = deepest ? chain.indexOf(deepest) : -1;
  return at >= 0 && at <= chain.indexOf(own);
}

export const unitVisible = (user: AuthUser, unit: UnitRef): boolean => inScope(user, unit) || containsUserUnit(user, unit);

export function visibleRows<T>(user: AuthUser, rows: T[], unitOf: (row: T) => UnitRef | null, keepUnitless = false): T[] {
  if (isNational(user)) return rows;
  return rows.filter(r => {
    const unit = unitOf(r);
    return unit ? unitVisible(user, unit) : keepUnitless;
  });
}

export function assertInScope(user: AuthUser, unit: UnitRef | null, what = 'record'): void {
  if (!unit || !inScope(user, unit)) throw Errors.outOfScope(what);
}

export function assertUnitVisible(user: AuthUser, unit: UnitRef | null, what = 'unit'): void {
  if (!unit || !unitVisible(user, unit)) throw Errors.outOfScope(what);
}
