// Generates docs/API_REFERENCE.html — every backend endpoint, grouped by module in workflow order.
// Routes, methods and summaries come from openapi.json (written by `npm run build`, checked in CI);
// permissions and source locations come from the controller methods (matched by operationId).
//
//   npm run api:docs          regenerate the page
//   npm run api:docs:check    fail if the committed page is out of date (CI)
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const OUT = join(ROOT, 'docs', 'API_REFERENCE.html');
const MODULES_FILE = join(ROOT, 'docs', 'api-modules.json');
const check = process.argv.includes('--check');
const dryRun = process.argv.includes('--list');

const spec = JSON.parse(readFileSync(join(ROOT, 'openapi.json'), 'utf8'));

// ── controllers: class → file, method → decorators ──────────────────────────────────────────────────────
function tsFiles(dir) {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsFiles(p) : n.endsWith('.controller.ts') ? [p] : [];
  });
}
const controllers = new Map();
for (const file of tsFiles(SRC)) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/export class (\w+)/g)) controllers.set(m[1], { file, text, at: m.index });
}
const DECO = /@(\w+)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g;
const strings = s => [...s.matchAll(/['"`]([^'"`]+)['"`]/g)].map(m => m[1]);
function classDecorators(c) {
  const head = c.text.slice(0, c.at);
  const block = head.slice(head.lastIndexOf(';') + 1);
  return [...block.matchAll(DECO)];
}
function methodInfo(c, method) {
  const re = new RegExp(`((?:\\s*@\\w+\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\)\\s*)+)\\s*(?:async\\s+)?${method}\\s*\\(`, 'g');
  re.lastIndex = c.at;
  const m = re.exec(c.text);
  if (!m) return null;
  const line = c.text.slice(0, m.index + m[0].length).split('\n').length;
  return { decorators: [...m[1].matchAll(DECO)], line };
}

// ── endpoints ───────────────────────────────────────────────────────────────────────────────────────────
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const problems = [];
const endpoints = [];
for (const [path, ops] of Object.entries(spec.paths)) {
  for (const method of METHODS) {
    const op = ops[method];
    if (!op) continue;
    const [cls, rawFn] = (op.operationId || '').split('_');
    const fn = (rawFn || '').replace(/\[\d+\]$/, '');
    const c = controllers.get(cls);
    const info = c && methodInfo(c, fn);
    if (!info) { problems.push(`no controller method for ${method.toUpperCase()} ${path} (${op.operationId})`); continue; }
    // same rule as PermissionsGuard (reflector.getAllAndOverride): method-level permissions replace class-level ones
    const permsOf = ds => ds.filter(d => d[1] === 'RequirePermissions').flatMap(d => strings(d[2]));
    const methodPerms = permsOf(info.decorators);
    const perm = [...new Set(methodPerms.length ? methodPerms : permsOf(classDecorators(c)))];
    const pub = [...classDecorators(c), ...info.decorators].some(d => d[1] === 'Public');
    const file = relative(ROOT, c.file);
    const parts = relative(join(SRC, 'modules'), c.file).split('/');
    const mod = file.startsWith('src/modules/')
      ? (parts[0] === 'logistics' && parts.length > 2 ? `logistics/${parts[1]}` : parts[0])
      : parts.at(-1).replace('.controller.ts', '');
    endpoints.push({ v: method.toUpperCase(), p: path.replace(/\{(\w+)\}/g, ':$1'), s: op.summary || '', perm, pub, v1: false, f: `backend/${file}`, l: info.line, mod });
  }
}
// /api/v1 aliases of an /api route with the same summary are shown once, flagged "also /api/v1"
const key = e => `${e.v} ${e.p}`;
const byKey = new Map(endpoints.map(e => [key(e), e]));
const aliases = endpoints.filter(e => {
  if (!e.p.startsWith('/api/v1/')) return false;
  const base = byKey.get(`${e.v} ${e.p.replace('/api/v1/', '/api/')}`);
  if (!base || base.s !== e.s) return false;
  base.v1 = true;
  return true;
});
const shown = endpoints.filter(e => !aliases.includes(e));

const modules = JSON.parse(readFileSync(MODULES_FILE, 'utf8'));
const known = new Set(modules.map(m => m.id));
const used = new Set(shown.map(e => e.mod));
for (const id of used) if (!known.has(id)) problems.push(`module "${id}" has endpoints but no entry in docs/api-modules.json (title, intro, group)`);
for (const m of modules) if (!used.has(m.id)) problems.push(`docs/api-modules.json lists "${m.id}" but it has no endpoints — remove it`);

if (dryRun) {
  const counts = {};
  for (const e of shown) counts[e.mod] = (counts[e.mod] || 0) + 1;
  console.log(JSON.stringify(counts, null, 1));
}
if (problems.length) {
  console.error(problems.map(p => `✗ ${p}`).join('\n'));
  process.exit(1);
}

const DATA = modules.map(m => ({
  group: m.group, id: m.id.replace('/', '-'), title: m.title, intro: m.intro,
  routes: shown.filter(e => e.mod === m.id).map(({ mod, ...r }) => r)
}));
const template = readFileSync(join(ROOT, 'docs', 'api-reference.template.html'), 'utf8');
const html = template
  .replace('__ENDPOINTS__', () => String(shown.length))
  .replace('__ALIASES__', () => String(aliases.length))
  .replace('__OPERATIONS__', () => String(endpoints.length))
  .replace('__DATA__', () => JSON.stringify(DATA).replace(/</g, '\\u003c'));

if (check) {
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (current !== html) {
    console.error('docs/API_REFERENCE.html is out of date — run `npm run api:docs` and commit it.');
    process.exit(1);
  }
  console.log(`API reference is up to date (${shown.length} endpoints).`);
} else {
  writeFileSync(OUT, html);
  console.log(`API reference: ${shown.length} endpoints (+${aliases.length} /api/v1 aliases, ${endpoints.length} operations) → ${relative(process.cwd(), OUT)}`);
}
