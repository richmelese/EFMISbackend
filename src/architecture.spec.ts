import * as fs from 'fs';
import * as path from 'path';

const MODULES = path.join(__dirname, 'modules');
const PLATFORM = ['auth', 'users', 'settings', 'audit', 'signatures', 'comments', 'alerts', 'notifications', 'admin-units', 'seasons', 'workflow', 'outbox', 'storage', 'external', 'scheduler', 'agronomy'];
const DOMAIN = ['farmers', 'demand', 'reviews', 'regional', 'aggregation', 'national', 'quota', 'integrations', 'reports', 'dashboard', 'ussd', 'logistics'];

const KNOWN_DEBT: Record<string, string> = {
  'scheduler -> farmers': 'kebele reminders read farmers; moves onto workflow deadlines in Phase 4',
  'scheduler -> national': 'document signature reminders; moves onto workflow deadlines in Phase 7',
  'scheduler -> quota': 'letter / PO reminders; moves onto workflow deadlines and outbox ack in Phases 8-9',
  'auth -> logistics': 'session revocation uses the logistics HotStateService (Redis); moves to a platform cache in Phase 10'
};

// Domain modules in roadmap / data-flow order (IMPLEMENTATION_ROADMAP.md). A module may import modules before it,
// never after it: a later phase must not make an accepted earlier one depend on it. To react to something later,
// an earlier module subscribes to a domain event (common/events) instead.
const FLOW = ['farmers', 'demand', 'reviews', 'aggregation', 'regional', 'national', 'quota', 'logistics', 'integrations', 'reports', 'ussd', 'dashboard'];
const FLOW_DEBT: Record<string, string> = {
  'farmers -> demand':
    'registration writes the season request, delete cancels open requests, GET /farmers/:id/demand-history and the offline registry sync bundle (farmers + demand) use DemandService; move them behind demand handlers of farmer events and a demand-owned route, RecommendationService into farmers'
};

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [p] : [];
  });
}

describe('architecture', () => {
  it('modules match the target layout (Stage C: kebele-review → reviews, approvals → workflow, hierarchy → admin-units)', () => {
    const present = fs.readdirSync(MODULES);
    for (const retired of ['kebele-review', 'approvals', 'hierarchy']) expect(present).not.toContain(retired);
    for (const m of [...PLATFORM, ...DOMAIN]) expect(present).toContain(m);
    expect(present.filter(m => !PLATFORM.includes(m) && !DOMAIN.includes(m))).toEqual([]);
  });

  it('uploaded files never touch the local filesystem: no module imports fs (MinIO via StorageService only)', () => {
    const offenders = [...PLATFORM, ...DOMAIN]
      .flatMap(mod => tsFiles(path.join(MODULES, mod)))
      .filter(f => /from ['"](node:)?fs(\/promises)?['"]|require\(['"](node:)?fs['"]\)/.test(fs.readFileSync(f, 'utf8')))
      .map(f => path.relative(MODULES, f));
    expect(offenders).toEqual([]);
  });

  it('platform modules never import domain modules (rule 2), apart from the listed debt', () => {
    const found = new Set<string>();
    for (const mod of PLATFORM) {
      for (const file of tsFiles(path.join(MODULES, mod))) {
        for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(/from ['"](\.[^'"]+)['"]/g)) {
          const target = path.relative(MODULES, path.resolve(path.dirname(file), spec)).split(path.sep)[0];
          if (DOMAIN.includes(target)) found.add(`${mod} -> ${target}`);
        }
      }
    }
    expect([...found].filter(v => !KNOWN_DEBT[v]).sort()).toEqual([]);
    expect(Object.keys(KNOWN_DEBT).filter(k => !found.has(k))).toEqual([]);
  });

  it('domain modules depend only on earlier modules in the flow (rule 3), apart from the listed debt', () => {
    expect([...FLOW].sort()).toEqual([...DOMAIN].sort());
    const found = new Set<string>();
    FLOW.forEach((mod, i) => {
      for (const file of tsFiles(path.join(MODULES, mod))) {
        for (const [, spec] of fs.readFileSync(file, 'utf8').matchAll(/from ['"](\.[^'"]+)['"]/g)) {
          const target = path.relative(MODULES, path.resolve(path.dirname(file), spec)).split(path.sep)[0];
          if (FLOW.indexOf(target) > i) found.add(`${mod} -> ${target}`);
        }
      }
    });
    expect([...found].filter(v => !FLOW_DEBT[v]).sort()).toEqual([]);
    expect(Object.keys(FLOW_DEBT).filter(k => !found.has(k))).toEqual([]);
  });
});
