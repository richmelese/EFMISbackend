import { Permission } from '../constants/permissions';

export interface AdministrativeScope {
  regionId: string | null;
  zoneId: string | null;
  woredaId: string | null;
  kebeleId: string | null;
  warehouseId?: string | null;
  adminUnitId?: string | null;
}

export interface AuthUser extends Readonly<AdministrativeScope> {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly role: string;
  readonly roleId?: string;
  readonly roleName?: string | null;
  readonly permissions?: readonly Permission[];
  readonly mustChangePassword?: boolean;
  readonly title: string | null;
  readonly unitPath?: string | null;
  readonly preferredLanguage: string;
  readonly jti?: string;
  readonly tokenExp?: number;
}

export interface RequestContext {
  readonly ip?: string;
  readonly source?: string;
  readonly sessionId?: string;
  readonly userAgent?: string;
}
