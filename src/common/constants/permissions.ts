export enum Role {
  DA = 'DA',
  KEBELE = 'KEBELE',
  WOREDA = 'WOREDA',
  ZONE = 'ZONE',
  REGION = 'REGION',
  MOA = 'MOA',
  FTWG = 'FTWG',
  ATI = 'ATI',
  EABC = 'EABC',
  PMO = 'PMO',
  ECAE = 'ECAE',
  ADMIN = 'ADMIN',
  AUDITOR = 'AUDITOR',
  LOGISTICS_MANAGER = 'LOGISTICS_MANAGER',
  DISPATCHER = 'DISPATCHER',
  FLEET_MANAGER = 'FLEET_MANAGER',
  DRIVER = 'DRIVER',
  WAREHOUSE_OPERATOR = 'WAREHOUSE_OPERATOR',
  VIEWER = 'VIEWER',
  UNION = 'UNION',
  PC = 'PC'
}

export const NATIONAL_ROLES: string[] = [Role.MOA, Role.FTWG, Role.ATI, Role.PMO, Role.EABC, Role.ECAE, Role.ADMIN, Role.AUDITOR, Role.LOGISTICS_MANAGER, Role.DISPATCHER, Role.FLEET_MANAGER];

export const FLEET_WIDE_ROLES: string[] = [Role.LOGISTICS_MANAGER, Role.DISPATCHER, Role.FLEET_MANAGER, Role.MOA, Role.PMO, Role.EABC, Role.ADMIN, Role.AUDITOR];

const FIELD = [Role.DA, Role.KEBELE, Role.WOREDA, Role.ZONE, Role.REGION];
const NATIONAL_VIEW = [Role.MOA, Role.FTWG, Role.ATI, Role.PMO, Role.ADMIN, Role.AUDITOR];
const LOG_OPS = [Role.LOGISTICS_MANAGER, Role.DISPATCHER, Role.FLEET_MANAGER];
const LOG_VIEW = [...LOG_OPS, Role.MOA, Role.PMO, Role.EABC, Role.ADMIN, Role.AUDITOR];

export const PERMISSIONS = {
  'farmers:read': [...FIELD, ...NATIONAL_VIEW, Role.VIEWER],
  'farmers:create': [Role.DA, Role.ADMIN],
  'farmers:update': [Role.DA, Role.KEBELE, Role.ADMIN],
  'farmers:delete': [Role.DA, Role.ADMIN],
  'farmers:documents': [Role.DA, Role.KEBELE, Role.ADMIN],
  'fayda:verify': [Role.DA, Role.KEBELE, Role.ADMIN],
  'farmers:reconcile': [Role.KEBELE, Role.WOREDA, Role.ZONE, Role.REGION, Role.MOA, Role.ADMIN],
  'kebele:review': [Role.KEBELE, Role.ADMIN],
  'aggregation:read': [...FIELD, ...NATIONAL_VIEW, Role.EABC, Role.VIEWER],
  'woreda:review': [Role.WOREDA, Role.ADMIN],
  'zone:review': [Role.ZONE, Role.ADMIN],
  'region:review': [Role.REGION, Role.ADMIN],
  'region:approve': [Role.REGION, Role.ADMIN],
  'review:comment': [...FIELD, Role.MOA, Role.FTWG, Role.ADMIN],
  'region:analyze': [Role.REGION, Role.ZONE, ...NATIONAL_VIEW],
  'region:submit': [Role.REGION, Role.ADMIN],
  'national:read': [Role.REGION, Role.EABC, ...NATIONAL_VIEW],
  'national:edit': [Role.MOA, Role.ADMIN],
  'ftwg:participate': [Role.FTWG, Role.MOA, Role.ATI],
  'ftwg:vote': [Role.FTWG],
  'ftwg:manage': [Role.FTWG, Role.MOA, Role.ADMIN],
  'document:sign': [Role.FTWG, Role.ATI, Role.MOA],
  'quota:read': [...FIELD, ...NATIONAL_VIEW, Role.EABC, Role.VIEWER, Role.UNION, Role.PC],
  'quota:generate': [Role.MOA, Role.ADMIN],
  'quota:request': [Role.REGION],
  'quota:decide': [Role.MOA, Role.ADMIN],
  'quota:allocate': [Role.MOA, Role.REGION, Role.ZONE, Role.WOREDA, Role.KEBELE, Role.ADMIN],
  'quota:farmer-allocate': [Role.PC, Role.ADMIN],
  'quota:amend': [Role.MOA, Role.REGION, Role.ZONE, Role.WOREDA, Role.ADMIN],
  'quota:letter': [Role.MOA, Role.ADMIN],
  'quota:acknowledge': [Role.REGION, Role.ZONE, Role.WOREDA, Role.KEBELE],
  'po:transmit': [Role.MOA, Role.ADMIN],
  'po:acknowledge': [Role.EABC],
  'integrations:read': [Role.REGION, Role.EABC, Role.ECAE, ...NATIONAL_VIEW, ...LOG_OPS],
  'integrations:write': [Role.EABC, Role.ECAE, Role.ADMIN],
  'alerts:read': [...FIELD, ...NATIONAL_VIEW, Role.EABC, Role.ECAE, ...LOG_OPS, Role.VIEWER, Role.UNION, Role.PC],
  'alerts:manage': [Role.MOA, Role.PMO, Role.ADMIN, Role.LOGISTICS_MANAGER, Role.DISPATCHER],
  'alerts:create': [Role.MOA, Role.PMO, Role.ECAE, Role.EABC, Role.REGION, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'audit:read': [Role.MOA, Role.PMO, Role.AUDITOR, Role.ADMIN],
  'reports:read': [Role.REGION, Role.EABC, ...NATIONAL_VIEW],
  'reports:edit': [Role.MOA, Role.EABC, Role.ADMIN],
  'drivers:read': [...LOG_VIEW, Role.DRIVER],
  'drivers:manage': [Role.LOGISTICS_MANAGER, Role.ADMIN],
  'drivers:verify': [Role.LOGISTICS_MANAGER, Role.ADMIN],
  'drivers:sensitive': [Role.LOGISTICS_MANAGER, Role.ADMIN],
  'fleet:read': [...LOG_VIEW],
  'fleet:manage': [Role.FLEET_MANAGER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'devices:manage': [Role.FLEET_MANAGER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'logistics:users:manage': [Role.LOGISTICS_MANAGER, Role.MOA, Role.ADMIN],
  'tracking:read': [...LOG_VIEW, Role.DRIVER, Role.WAREHOUSE_OPERATOR],
  'tracking:ingest': [Role.FLEET_MANAGER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'tracking:simulate': [Role.FLEET_MANAGER, Role.LOGISTICS_MANAGER, Role.DISPATCHER, Role.ADMIN],
  'shipments:read': [...LOG_VIEW, Role.DRIVER, Role.WAREHOUSE_OPERATOR, Role.REGION],
  'shipments:manage': [Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'trips:dispatch': [Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'trips:driver': [Role.DRIVER, Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'trips:loading': [Role.WAREHOUSE_OPERATOR, Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'deliveries:confirm': [Role.WAREHOUSE_OPERATOR, Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'warehouses:read': [...LOG_VIEW, Role.WAREHOUSE_OPERATOR, Role.REGION],
  'warehouses:manage': [Role.LOGISTICS_MANAGER, Role.ADMIN],
  'inventory:transact': [Role.WAREHOUSE_OPERATOR, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'inventory:qc': [Role.ECAE, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'shipments:scan': [Role.WAREHOUSE_OPERATOR, Role.DRIVER, Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.ADMIN],
  'incidents:read': [...LOG_VIEW, Role.WAREHOUSE_OPERATOR, Role.DRIVER],
  'incidents:report': [Role.DRIVER, Role.DISPATCHER, Role.LOGISTICS_MANAGER, Role.FLEET_MANAGER, Role.WAREHOUSE_OPERATOR, Role.ADMIN],
  'incidents:manage': [Role.LOGISTICS_MANAGER, Role.PMO, Role.ADMIN],
  'routes:manage': [Role.LOGISTICS_MANAGER, Role.DISPATCHER, Role.ADMIN],
  'geofences:manage': [Role.LOGISTICS_MANAGER, Role.DISPATCHER, Role.ADMIN],
  'logistics:reports': [...LOG_VIEW],
  'jobs:manage': [Role.LOGISTICS_MANAGER, Role.ADMIN],

  'users:manage': [Role.ADMIN],
  'roles:manage': [Role.ADMIN],
  'units:manage': [Role.ADMIN],
  'settings:manage': [Role.MOA, Role.ADMIN]
} as const;

export type Permission = keyof typeof PERMISSIONS;

export function defaultGrant(role: string, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly string[]).includes(role);
}

export function can(user: { permissions?: readonly string[] } | null | undefined, permission: Permission): boolean {
  return !!user?.permissions?.includes(permission);
}
