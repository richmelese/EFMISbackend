import { Permission } from "./permissions";

export const PERMISSION_CATALOG: Record<
  Permission,
  { group: string; description: string; sensitive?: boolean }
> = {
  "farmers:read": {
    group: "Farmer registry",
    description: "View farmer records in your administrative scope",
  },
  "farmers:create": {
    group: "Farmer registry",
    description: "Register new farmers",
  },
  "farmers:update": {
    group: "Farmer registry",
    description: "Edit farmer records",
  },
  "farmers:delete": {
    group: "Farmer registry",
    description: "Delete draft farmer records",
  },
  "farmers:documents": {
    group: "Farmer registry",
    description: "Upload and view farmer documents",
    sensitive: true,
  },
  "farmers:reconcile": {
    group: "Farmer registry",
    description: "Review Fayda / ATI changes to farmer records, run re-verification, see the reconciliation report",
  },
  "fayda:verify": {
    group: "Farmer registry",
    description: "Verify identity against Fayda / land against NRLAIS",
  },
  "kebele:review": {
    group: "Demand review",
    description: "Approve, reject or return farmer registrations (Kebele)",
  },
  "aggregation:read": {
    group: "Demand review",
    description: "View demand aggregation and drill-down",
  },
  "woreda:review": {
    group: "Demand review",
    description: "Woreda-level review and adjustment",
  },
  "zone:review": {
    group: "Demand review",
    description: "Zone-level review and adjustment",
  },
  "region:review": {
    group: "Demand review",
    description: "Regional review, return, partial approval and adjustment of zone demand packages",
  },
  "region:approve": {
    group: "Demand review",
    description: "Final statutory approval of the regional demand package by the Regional Bureau Head",
    sensitive: true,
  },
  "review:comment": {
    group: "Demand review",
    description: "Comment on review items",
  },
  "region:analyze": {
    group: "Demand review",
    description: "Regional soil and demand analysis",
  },
  "region:submit": {
    group: "Demand review",
    description: "Submit the regional demand to national level",
  },
  "national:read": {
    group: "National planning",
    description: "View national validation and the formal demand document",
  },
  "national:edit": {
    group: "National planning",
    description: "Edit national validation figures",
  },
  "ftwg:participate": {
    group: "National planning",
    description: "Take part in Fertilizer Technical Working Group sessions",
  },
  "ftwg:vote": {
    group: "National planning",
    description: "Vote in FTWG sessions",
  },
  "ftwg:manage": {
    group: "National planning",
    description: "Manage FTWG sessions and agenda",
  },
  "document:sign": {
    group: "National planning",
    description: "E-sign the formal demand document",
    sensitive: true,
  },
  "quota:read": {
    group: "Quota allocation",
    description: "View quota allocations",
  },
  "quota:generate": {
    group: "Quota allocation",
    description: "Generate provisional national quotas",
  },
  "quota:request": {
    group: "Quota allocation",
    description: "Request a quota change (region)",
  },
  "quota:decide": {
    group: "Quota allocation",
    description: "Decide on quota change requests",
  },
  "quota:allocate": {
    group: "Quota allocation",
    description: "Allocate quota to lower administrative units",
  },
  "quota:farmer-allocate": {
    group: "Quota allocation",
    description: "Split a cooperative quota among its farmers",
  },
  "quota:amend": {
    group: "Quota allocation",
    description: "Amend allocated quotas",
  },
  "quota:letter": {
    group: "Quota allocation",
    description: "Issue quota allocation letters",
  },
  "quota:acknowledge": {
    group: "Quota allocation",
    description: "Acknowledge received quota allocations",
  },
  "po:transmit": {
    group: "Procurement",
    description: "Transmit purchase orders to EABC",
  },
  "po:acknowledge": {
    group: "Procurement",
    description: "Acknowledge purchase orders (EABC)",
  },
  "integrations:read": {
    group: "Integrations",
    description:
      "View integration dashboards (procurement, quality, logistics feeds)",
  },
  "integrations:write": {
    group: "Integrations",
    description: "Record integration data (EABC / ECAE)",
  },
  "alerts:read": { group: "Alerts", description: "View alerts" },
  "alerts:manage": {
    group: "Alerts",
    description: "Assign, resolve, close and snooze alerts",
  },
  "alerts:create": { group: "Alerts", description: "Raise manual alerts" },
  "audit:read": {
    group: "Administration",
    description: "View the immutable audit trail",
    sensitive: true,
  },
  "reports:read": {
    group: "Reports",
    description: "View daily operational reports",
  },
  "reports:edit": {
    group: "Reports",
    description: "Edit daily operational reports",
  },
  "drivers:read": {
    group: "Drivers",
    description: "View driver records (scoped for drivers to themselves)",
  },
  "drivers:manage": {
    group: "Drivers",
    description:
      "Create and edit drivers, documents, availability; suspend/reactivate",
  },
  "drivers:verify": {
    group: "Drivers",
    description: "Verify drivers and their documents",
  },
  "drivers:sensitive": {
    group: "Drivers",
    description:
      "See licence numbers and open identity documents / proof of delivery files",
    sensitive: true,
  },
  "fleet:read": {
    group: "Fleet & GPS",
    description: "View trucks, vehicle types and their status",
  },
  "fleet:manage": {
    group: "Fleet & GPS",
    description:
      "Register and edit trucks and vehicle types; change truck status",
  },
  "devices:manage": {
    group: "Fleet & GPS",
    description: "Register, pair, unpair and retire GPS devices; see IMEI/SIM",
    sensitive: true,
  },
  "logistics:users:manage": {
    group: "Fleet & GPS",
    description: "Create and manage logistics staff accounts (dispatchers, fleet managers, storekeepers, drivers)",
  },
  "tracking:read": {
    group: "Fleet & GPS",
    description: "View live positions and location history (scoped)",
  },
  "tracking:ingest": {
    group: "Fleet & GPS",
    description: "Push positions manually / GPS simulator (diagnostics)",
  },
  "tracking:simulate": {
    group: "Fleet & GPS",
    description: "Use the GPS simulator and the per-truck 'Simulate online' switch (demo / pilot)",
  },
  "shipments:read": {
    group: "Shipments & trips",
    description: "View shipments and trips (scoped)",
  },
  "shipments:manage": {
    group: "Shipments & trips",
    description: "Create, plan, hold and cancel shipments",
  },
  "trips:dispatch": {
    group: "Shipments & trips",
    description: "Create trips, assign truck/driver, dispatch, complete, abort",
  },
  "trips:driver": {
    group: "Shipments & trips",
    description:
      "Driver actions: accept, pre-trip checklist, incidents, arrival",
  },
  "trips:loading": {
    group: "Shipments & trips",
    description: "Record loading at the origin warehouse",
  },
  "deliveries:confirm": {
    group: "Shipments & trips",
    description: "Confirm deliveries with receiver, quantity and proof",
  },
  "warehouses:read": {
    group: "Warehouses & stock",
    description: "View warehouses and stock (scoped)",
  },
  "warehouses:manage": {
    group: "Warehouses & stock",
    description: "Create and edit warehouses and products",
  },
  "inventory:transact": {
    group: "Warehouses & stock",
    description: "Record stock receipts, transfers, adjustments, damage",
  },
  "inventory:qc": {
    group: "Warehouses & stock",
    description:
      "Put stock lots on quality hold, release or reject them (ECAE / quality officer)",
  },
  "shipments:scan": {
    group: "Shipments & trips",
    description:
      "Record QR custody scans (dispatch, checkpoint, handover, receipt)",
  },
  "incidents:read": {
    group: "Security incidents",
    description:
      "View security incidents (theft, diversion, accidents) in your scope",
  },
  "incidents:report": {
    group: "Security incidents",
    description: "Report a security incident",
  },
  "incidents:manage": {
    group: "Security incidents",
    description:
      "Investigate, resolve and close security incidents; record police reports",
    sensitive: true,
  },
  "routes:manage": {
    group: "Routes & geofences",
    description: "Create and edit routes and milestones",
  },
  "geofences:manage": {
    group: "Routes & geofences",
    description: "Create and edit geofences and their rules",
  },
  "logistics:reports": {
    group: "Reports",
    description: "Logistics control tower and reports",
  },
  "jobs:manage": {
    group: "Administration",
    description: "Inspect and retry background jobs",
  },
  "users:manage": {
    group: "Administration",
    description:
      "Create users, change roles and scope, deactivate, reset passwords",
    sensitive: true,
  },
  "roles:manage": {
    group: "Administration",
    description: "Create roles and change which permissions each role has",
    sensitive: true,
  },
  "units:manage": {
    group: "Administration",
    description:
      "Create, edit, move, deactivate and import administrative units",
    sensitive: true,
  },
  "settings:manage": {
    group: "Administration",
    description: "Change system settings and thresholds",
  },
};

export const SYSTEM_ROLE_META: Record<
  string,
  { name: string; level: string; description: string }
> = {
  DA: {
    name: "Development Agent (DA)",
    level: "Kebele",
    description: "Farmer data capture, offline registration & demand intake",
  },
  KEBELE: {
    name: "Kebele Agricultural Officer",
    level: "Kebele",
    description: "First-line verification and kebele sign-off",
  },
  WOREDA: {
    name: "Woreda Agricultural Officer",
    level: "Woreda",
    description: "Woreda aggregation and adjustment",
  },
  ZONE: {
    name: "Zone Agricultural Officer",
    level: "Zone",
    description: "Zone review and consolidation",
  },
  REGION: {
    name: "Regional Bureau of Agriculture",
    level: "Region",
    description: "Regional analysis and submission",
  },
  MOA: {
    name: "Ministry of Agriculture",
    level: "National",
    description: "National validation, quotas and oversight",
  },
  FTWG: {
    name: "Fertilizer Technical Working Group",
    level: "National",
    description: "Technical validation and voting",
  },
  ATI: {
    name: "Agricultural Transformation Institute",
    level: "National",
    description: "Co-signatory of the demand document",
  },
  EABC: {
    name: "Ethiopian Agricultural Businesses Corporation",
    level: "National",
    description: "Procurement and import",
  },
  PMO: {
    name: "Prime Minister's Office",
    level: "National",
    description: "Executive oversight and critical events",
  },
  ECAE: {
    name: "Ethiopian Conformity Assessment Enterprise",
    level: "National",
    description: "Quality control laboratory",
  },
  ADMIN: {
    name: "System Administrator",
    level: "National",
    description: "Users, roles, configuration and audit",
  },
  AUDITOR: {
    name: "Auditor / Viewer",
    level: "National",
    description: "Read-only oversight and reports",
  },
  LOGISTICS_MANAGER: {
    name: "Logistics Manager",
    level: "Enterprise",
    description: "Operations, shipments, drivers and fleet oversight",
  },
  DISPATCHER: {
    name: "Dispatcher",
    level: "Enterprise",
    description: "Assign trucks/drivers, dispatch and monitor trips",
  },
  FLEET_MANAGER: {
    name: "Fleet Manager",
    level: "Enterprise",
    description: "Truck/device status, maintenance and GPS device mapping",
  },
  DRIVER: {
    name: "Driver",
    level: "Field",
    description: "Own assigned trips: acceptance, pre-trip checks, incidents",
  },
  WAREHOUSE_OPERATOR: {
    name: "Warehouse Operator",
    level: "Facility",
    description:
      "Loading, stock movements and receipt confirmation for one warehouse",
  },
  VIEWER: {
    name: "Viewer",
    level: "Any",
    description: "Read-only access to the data of one administrative unit",
  },
  UNION: {
    name: "Cooperative Union",
    level: "Union",
    description: "Union staff: allocations and deliveries of the union",
  },
  PC: {
    name: "Primary Cooperative",
    level: "Cooperative",
    description:
      "Primary cooperative staff: allocations and distribution to farmers",
  },
};

export const DEFAULT_CUSTOM_ROLES: Array<{
  id: string;
  name: string;
  baseRole: string;
  level: string;
  description: string;
  permissions: Permission[];
}> = [
  {
    id: "REGIONAL_BUREAU_HEAD",
    name: "Regional Bureau Head",
    baseRole: "REGION",
    level: "Region",
    description:
      "Head of the Regional Bureau of Agriculture: signs and submits the regional demand to MoA",
    permissions: [
      "farmers:read",
      "aggregation:read",
      "review:comment",
      "region:review",
      "region:approve",
      "region:analyze",
      "region:submit",
      "national:read",
      "quota:read",
      "quota:request",
      "quota:allocate",
      "quota:amend",
      "quota:acknowledge",
      "integrations:read",
      "alerts:read",
      "alerts:create",
      "reports:read",
      "shipments:read",
      "warehouses:read",
    ],
  },
  {
    id: "REGIONAL_EXPERT",
    name: "Regional Fertilizer & Soil Expert",
    baseRole: "REGION",
    level: "Region",
    description:
      "Agronomic expert at the Regional Bureau of Agriculture: reviews zone packages and performs soil/demand analysis",
    permissions: [
      "farmers:read",
      "aggregation:read",
      "review:comment",
      "region:review",
      "region:analyze",
      "quota:read",
      "quota:acknowledge",
      "alerts:read",
      "reports:read",
    ],
  },
  {
    id: "FTWG_CHAIR",
    name: "FTWG Chair",
    baseRole: "FTWG",
    level: "National",
    description:
      "Chair of the Fertilizer Technical Working Group: runs sessions and signs the national demand document",
    permissions: [
      "farmers:read",
      "aggregation:read",
      "national:read",
      "ftwg:participate",
      "ftwg:vote",
      "ftwg:manage",
      "document:sign",
      "quota:read",
      "alerts:read",
    ],
  },
  {
    id: "MOA_STATE_MINISTER",
    name: "MoA State Minister",
    baseRole: "MOA",
    level: "National",
    description:
      "Final MoA signatory of the national demand document and quota decisions",
    permissions: [
      "farmers:read",
      "aggregation:read",
      "national:read",
      "document:sign",
      "quota:read",
      "quota:decide",
      "alerts:read",
      "reports:read",
    ],
  },
];

export const ADMIN_LOCKED_PERMISSIONS: Permission[] = [
  "users:manage",
  "roles:manage",
];

export const ROLE_UNIT_TYPES: Record<string, readonly string[] | "ANY"> = {
  DA: ["KEBELE"],
  KEBELE: ["KEBELE"],
  WOREDA: ["WOREDA", "SPECIAL_WOREDA"],
  ZONE: ["ZONE"],
  REGION: ["REGION", "CITY_ADMIN"],
  UNION: ["UNION"],
  PC: ["PC"],
  VIEWER: "ANY",
};

export const unitTypesFor = (baseRole: string): readonly string[] | "ANY" =>
  ROLE_UNIT_TYPES[baseRole] ?? [];
