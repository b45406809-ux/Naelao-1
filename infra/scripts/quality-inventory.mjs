#!/usr/bin/env node
// NQA03 inventory generator. Deterministic (sorted, no timestamps) outputs under docs/quality/inventory/.
//   node infra/scripts/quality-inventory.mjs                 write inventory files
//   node infra/scripts/quality-inventory.mjs --check         regenerate in memory; exit 1 if committed files differ
//   node infra/scripts/quality-inventory.mjs --live <env>    read-only wrangler queries -> drift-<env>.json (staging|production)
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseToml } from './quality-inventory/toml.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = join(ROOT, 'docs/quality/inventory');
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', '.git', '.wrangler', '.turbo', 'coverage', 'out', '.open-next', '.vercel', 'build', '.cache', 'test-results', 'playwright-report']);
const SCOPES = ['top-level', 'staging', 'production'];

// Baseline facts from spec section 4.2 / 4.1 (static, flagged as such in output).
const BASELINE_DEPLOYED_WORKERS = ['email', 'ws-gateway', 'analytics', 'portal-router', 'agentport', 'spaces', 'billing', 'credentials', 'notifications', 'knowledge', 'browser', 'mcp-hub', 'sandboxes', 'eval', 'marketplace', 'auth', 'provisioner', 'workflows', 'router', 'agents', 'artifact'];
const APP_HOSTS = {
  launch: { hosts: ['naelao.com', 'www.naelao.com'], deployed: true },
  shell: { hosts: ['app.naelao.com'], deployed: true, note: 'single-product mode: / is equivalent to /p/naelao' },
  dashboard: { hosts: ['dash.naelao.com'], deployed: true },
  portal: { hosts: [], deployed: false },
  'marketplace-web': { hosts: [], deployed: false },
  widget: { hosts: [], deployed: false },
  launchpad: { hosts: [], deployed: false },
  'ui-sdk-poc': { hosts: [], deployed: false },
};
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const by = (...keys) => (a, b) => { for (const k of keys) { const c = cmp(String(a[k] ?? ''), String(b[k] ?? '')); if (c) return c; } return 0; };
const rel = (p) => relative(ROOT, p).split('\\').map((s) => s).join('/');
const isTest = (p) => /(\.test\.|\.spec\.|\/tests?\/|\/__tests__\/|\.d\.ts$)/.test(p);

const fileCache = new Map();
const read = (p) => { if (!fileCache.has(p)) fileCache.set(p, readFileSync(p, 'utf8')); return fileCache.get(p); };
function walk(dir, filter = () => true, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name))) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), filter, acc); }
    else if (filter(join(dir, e.name))) acc.push(join(dir, e.name));
  }
  return acc;
}
const lineOf = (text, idx) => { let n = 1; for (let i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) n++; return n; };
const dirs = (p) => (existsSync(p) ? readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name)).map((e) => e.name).sort() : []);
// Route inventory scope follows the actual worker directories with Wrangler manifests. Keep this
// derived so adding a worker (for example eval or credentials) cannot silently omit its routes.
const ROUTE_WORKERS = dirs(join(ROOT, 'workers')).filter((worker) => existsSync(join(ROOT, 'workers', worker, 'wrangler.toml')));

// ---------- output formatting: stable, one array row per line ----------
function fmt(v, indent = 0) {
  const pad = '  '.repeat(indent);
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    if (v.every((x) => x === null || typeof x !== 'object')) return JSON.stringify(v);
    return `[\n${v.map((x) => `${pad}  ${typeof x === 'object' && x && !Array.isArray(x) && indent >= 1 ? JSON.stringify(x) : fmt(x, indent + 1)}`).join(',\n')}\n${pad}]`;
  }
  if (v && typeof v === 'object') {
    const ks = Object.keys(v);
    if (!ks.length) return '{}';
    return `{\n${ks.map((k) => `${pad}  ${JSON.stringify(k)}: ${fmt(v[k], indent + 1)}`).join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(v);
}
const render = (obj) => `${fmt(obj)}\n`;

// ---------- wrangler ----------
function loadWorkers() {
  const out = [];
  for (const name of dirs(join(ROOT, 'workers'))) {
    const p = join(ROOT, 'workers', name, 'wrangler.toml');
    if (!existsSync(p)) continue;
    const text = read(p);
    let toml;
    try { toml = parseToml(text); } catch (e) { throw new Error(`${rel(p)}: ${e.message}`); }
    out.push({ dir: name, path: rel(p), text, toml });
  }
  return out;
}
const scopeConfig = (w, scope) => (scope === 'top-level' ? w.toml : w.toml.env?.[scope]);
const scriptName = (w, scope) => {
  const c = scopeConfig(w, scope);
  if (!c) return null;
  if (scope === 'top-level') return c.name ?? null;
  return c.name ?? (w.toml.name ? `${w.toml.name}-${scope} (derived)` : null);
};
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const routeStr = (r) => (typeof r === 'string' ? { pattern: r } : { pattern: r.pattern, ...(r.custom_domain ? { custom_domain: true } : {}), ...(r.zone_name ? { zone_name: r.zone_name } : {}), ...(r.zone_id ? { zone_id: '<set>' } : {}) });

function bindingRows(w, scope) {
  const c = scopeConfig(w, scope); if (!c) return [];
  const rows = []; const add = (kind, binding, target, detail) => rows.push({ worker: w.dir, scope, kind, binding: binding ?? null, target: target ?? null, ...(detail && Object.keys(detail).length ? { detail } : {}) });
  for (const s of arr(c.services)) add('service', s.binding, s.service, s.entrypoint ? { entrypoint: s.entrypoint } : {});
  for (const d of arr(c.durable_objects?.bindings)) add('durable_object', d.name, d.class_name, d.script_name ? { script_name: d.script_name } : {});
  for (const m of arr(c.migrations)) add('do_migration', m.tag, null, Object.fromEntries(['new_classes', 'new_sqlite_classes', 'renamed_classes', 'deleted_classes', 'transferred_classes'].filter((k) => m[k]?.length).map((k) => [k, m[k]])));
  for (const d of arr(c.d1_databases)) add('d1', d.binding, d.database_name, { ...(d.migrations_dir ? { migrations_dir: d.migrations_dir } : {}), ...(d.database_id ? { database_id_set: true } : {}) });
  for (const k of arr(c.kv_namespaces)) add('kv', k.binding, k.id ? '<id set>' : null, {});
  for (const r of arr(c.r2_buckets)) add('r2', r.binding, r.bucket_name, {});
  for (const v of arr(c.vectorize)) add('vectorize', v.binding, v.index_name, {});
  for (const q of arr(c.queues?.producers)) add('queue_producer', q.binding, q.queue, {});
  for (const q of arr(c.queues?.consumers)) add('queue_consumer', null, q.queue, Object.fromEntries(['dead_letter_queue', 'max_batch_size', 'max_batch_timeout', 'max_retries', 'max_concurrency'].filter((k) => q[k] !== undefined).map((k) => [k, q[k]])));
  for (const s of arr(c.send_email)) add('send_email', s.name, s.destination_address ?? null, s.allowed_destination_addresses ? { allowed_destination_addresses: s.allowed_destination_addresses } : {});
  for (const k of arr(c.containers)) add('container', k.class_name, k.image, Object.fromEntries(['max_instances', 'instance_type', 'name'].filter((x) => k[x] !== undefined).map((x) => [x, k[x]])));
  for (const a of arr(c.analytics_engine_datasets)) add('analytics_engine', a.binding, a.dataset, {});
  for (const x of arr(c.workflows)) add('workflow', x.binding, x.name, { class_name: x.class_name, ...(x.script_name ? { script_name: x.script_name } : {}) });
  for (const x of arr(c.worker_loaders)) add('worker_loader', x.binding, null, {});
  for (const x of arr(c.hyperdrive)) add('hyperdrive', x.binding, null, {});
  for (const x of arr(c.ratelimits ?? c.unsafe?.bindings)) add('ratelimit_or_unsafe', x.name ?? x.binding, x.type ?? null, {});
  if (c.ai) add('ai', c.ai.binding, null, {});
  if (c.browser) add('browser', c.browser.binding, null, {});
  if (c.images) add('images', c.images.binding, null, {});
  const known = new Set(['name', 'main', 'compatibility_date', 'compatibility_flags', 'workers_dev', 'route', 'routes', 'triggers', 'vars', 'env', 'services', 'durable_objects', 'migrations', 'd1_databases', 'kv_namespaces', 'r2_buckets', 'vectorize', 'queues', 'send_email', 'containers', 'analytics_engine_datasets', 'workflows', 'worker_loaders', 'hyperdrive', 'ai', 'browser', 'images', 'observability', 'placement', 'limits', 'assets', 'build', 'account_id', 'preview_urls', 'keep_vars', 'minify', 'logpush', 'tail_consumers', 'upload_source_maps', 'unsafe', 'ratelimits', 'secrets', 'find_additional_modules', 'rules', 'no_bundle', 'base_dir', 'compatibility_flag', 'dev', 'define', 'alias', 'tsconfig', 'jsx_factory', 'jsx_fragment']);
  for (const k of Object.keys(c).sort()) if (!known.has(k)) add('other', k, null, {});
  return rows;
}

const classifyValue = (name, value) => {
  const s = String(value);
  const flag = /_(ENABLED|ACCEPTED)$/.test(name) || /^(true|false)$/.test(s);
  let cls = 'public';
  if (/^(https?|wss?):\/\//.test(s)) cls = 'url';
  else if (/^[0-9a-f]{32}$/i.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || /_(ACCOUNT_ID|ZONE_ID|TENANT_ID|PRODUCT_ID)$/.test(name)) cls = 'id';
  return { cls, flag, empty: s === '' };
};

function secretsFromComments(w) {
  const names = new Set();
  for (const m of w.text.matchAll(/wrangler\s+secret\s+put\s+([A-Z][A-Z0-9_]+)/g)) names.add(m[1]);
  for (const m of w.text.matchAll(/^\s*#\s*(?:secrets?|Secrets?)\s*(?:\([^)]*\))?\s*:\s*([A-Z][A-Z0-9_,\s]+)$/gm)) for (const n of m[1].split(/[,\s]+/)) if (/^[A-Z][A-Z0-9_]{2,}$/.test(n)) names.add(n);
  for (const k of arr(w.toml.secrets?.required)) names.add(k);
  return [...names].sort();
}

function envInterfaceFields(workerDir, boundNames) {
  const files = walk(join(ROOT, 'workers', workerDir, 'src'), (p) => /\.ts$/.test(p) && !isTest(rel(p)));
  const found = new Map();
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(/(?:interface\s+Env\b[^{]*|type\s+Env\s*=\s*)\{/g)) {
      let depth = 1; let i = m.index + m[0].length; const start = i;
      while (i < text.length && depth) { if (text[i] === '{') depth++; else if (text[i] === '}') depth--; i++; }
      const body = text.slice(start, i - 1);
      for (const fm of body.matchAll(/^\s{0,4}([A-Z][A-Z0-9_]+)(\?)?:\s*string(\s*\|\s*undefined)?\s*;/gm)) {
        if (!boundNames.has(fm[1]) && !found.has(fm[1])) found.set(fm[1], { name: fm[1], optional: !!(fm[2] || fm[3]), file: `${rel(f)}:${lineOf(text, m.index)}` });
      }
    }
  }
  return [...found.values()].sort(by('name'));
}

function buildWorkerInventories() {
  const ws = loadWorkers();
  const workers = []; const bindings = []; const queues = []; const crons = []; const config = [];
  const serviceEdges = [];
  for (const w of ws) {
    const scopes = {}; const missing = [];
    const wBound = new Set(); const wVars = new Set();
    for (const scope of SCOPES) {
      const c = scopeConfig(w, scope);
      if (!c) { if (scope !== 'top-level') missing.push(scope); continue; }
      const rows = bindingRows(w, scope); bindings.push(...rows);
      for (const r of rows) { if (r.binding && !['do_migration', 'other'].includes(r.kind)) wBound.add(r.binding); if (r.kind === 'send_email' && r.binding) wBound.add(r.binding); }
      for (const r of rows.filter((x) => x.kind === 'service')) serviceEdges.push({ from: w.dir, scope, binding: r.binding, to: r.target });
      const routes = [...arr(c.routes), ...arr(c.route)].map(routeStr);
      scopes[scope] = {
        script_name: scriptName(w, scope),
        main: c.main ?? (scope === 'top-level' ? null : (w.toml.main ?? null)),
        workers_dev: c.workers_dev ?? null,
        routes,
        durable_object_classes: arr(c.durable_objects?.bindings).map((d) => d.class_name).sort(),
        migration_tags: arr(c.migrations).map((m) => m.tag),
        crons: arr(c.triggers?.crons),
        containers: arr(c.containers).map((k) => k.class_name),
        send_email: arr(c.send_email).map((s) => s.name),
        binding_counts: Object.fromEntries([...new Set(rows.map((r) => r.kind))].sort().map((k) => [k, rows.filter((r) => r.kind === k).length])),
      };
      for (const q of arr(c.queues?.producers)) queues.push({ queue: q.queue, role: 'producer', worker: w.dir, scope, binding: q.binding });
      for (const q of arr(c.queues?.consumers)) queues.push({ queue: q.queue, role: 'consumer', worker: w.dir, scope, dead_letter_queue: q.dead_letter_queue ?? null, max_batch_size: q.max_batch_size ?? null, max_retries: q.max_retries ?? null });
      for (const cr of arr(c.triggers?.crons)) crons.push({ worker: w.dir, scope, script_name: scriptName(w, scope), cron: cr });
      for (const [name, value] of Object.entries(c.vars ?? {}).sort(([a], [b]) => cmp(a, b))) {
        wVars.add(name);
        const k = classifyValue(name, value);
        config.push({ worker: w.dir, scope, kind: 'var', name, class: k.cls, ...(k.flag ? { flag: true } : {}), ...(k.empty ? { empty: true } : {}), ...(k.cls === 'id' ? {} : { value: value }) });
      }
    }
    const declared = secretsFromComments(w);
    const bound = new Set([...wBound, ...wVars]);
    const candidates = envInterfaceFields(w.dir, bound);
    for (const s of declared) config.push({ worker: w.dir, scope: 'any', kind: 'secret_declared', name: s, source: 'wrangler.toml comments (wrangler secret put)' });
    for (const s of candidates) if (!declared.includes(s.name)) config.push({ worker: w.dir, scope: 'any', kind: 'secret_candidate', name: s.name, optional: s.optional, source: `Env interface (heuristic): ${s.file}` });
    workers.push({
      worker: w.dir, wrangler: w.path, name: w.toml.name ?? null,
      baseline_deployed: BASELINE_DEPLOYED_WORKERS.includes(w.dir),
      compatibility_date: w.toml.compatibility_date ?? null,
      missing_env_sections: missing,
      declared_secrets: declared,
      scopes,
    });
  }
  const sortRows = (rows, ...k) => rows.sort(by(...k));
  sortRows(bindings, 'worker', 'scope', 'kind', 'binding', 'target');
  sortRows(queues, 'queue', 'role', 'worker', 'scope');
  sortRows(crons, 'worker', 'scope', 'cron');
  sortRows(config, 'worker', 'scope', 'kind', 'name');
  sortRows(serviceEdges, 'from', 'scope', 'binding', 'to');
  return { workers, bindings, queues, crons, config, serviceEdges, workerDirs: ws.map((w) => w.dir) };
}

// ---------- pages ----------
function toRoute(appDirRel) {
  const segs = appDirRel.split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  return `/${segs.join('/')}`;
}
function importedFiles(file, appSrc) {
  const text = read(file); const out = new Set();
  for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
    let base = null;
    if (m[1].startsWith('@/')) base = join(appSrc, m[1].slice(2));
    else if (m[1].startsWith('.')) base = resolve(dirname(file), m[1]);
    if (!base) continue;
    for (const cand of [base, `${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')]) if (existsSync(cand) && statSync(cand).isFile()) { out.add(cand); break; }
  }
  return [...out];
}
const apiCallsIn = (files) => {
  const calls = new Set();
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(/(?:apiFetch|fetch|api[A-Za-z]*)\(\s*(?:`\$\{[^}]*\}|["'`])(\/(?:v1|auth|internal)[^"'`$?]*)/g)) calls.add(m[1].replace(/\/$/, ''));
  }
  return [...calls].sort();
};
function buildPages() {
  const apps = {};
  for (const app of dirs(join(ROOT, 'apps'))) {
    const meta = APP_HOSTS[app] ?? { hosts: [], deployed: false };
    const entry = { app, hosts: meta.hosts, deployed: meta.deployed, ...(meta.note ? { note: meta.note } : {}), status: meta.deployed ? 'in scope' : 'out of scope until deployed', pages: [], other_entries: [] };
    const appSrc = join(ROOT, 'apps', app, 'src');
    const appDir = join(appSrc, 'app');
    if (existsSync(appDir)) {
      for (const f of walk(appDir, (p) => /\/(page|route)\.(tsx|ts|jsx|js)$/.test(p))) {
        const relDir = relative(appDir, dirname(f));
        const isRoute = /\/route\.[tj]sx?$/.test(f);
        const route = toRoute(relDir);
        const same = walk(dirname(f), (p) => /\.(tsx|ts)$/.test(p) && !isTest(p) && dirname(p) === dirname(f));
        const imported = same.flatMap((s) => importedFiles(s, appSrc));
        const calls = apiCallsIn([...new Set([...same, ...imported])]);
        const anon = /(^|\/)(login|signup|verify-email|accept-invitation|reset-password)$/.test(route);
        entry.pages.push({ route, kind: isRoute ? 'route-handler' : 'page', file: rel(f), principal_hint: anon ? 'anonymous' : app === 'dashboard' ? 'builder owner|admin|member' : app === 'shell' ? 'end user' : 'unknown', api_calls_best_effort: calls });
      }
      entry.pages.sort(by('route', 'kind'));
    } else {
      for (const f of walk(join(ROOT, 'apps', app), (p) => /\.(html)$/.test(p) && !/node_modules/.test(p))) entry.other_entries.push(rel(f));
      for (const f of existsSync(appSrc) ? walk(appSrc, (p) => /\.(tsx?|html)$/.test(p) && !isTest(p)).slice(0, 0) : []) entry.other_entries.push(rel(f));
      entry.other_entries.sort();
    }
    apps[app] = entry;
  }
  return {
    _meta: { source: 'apps/*/src/app (Next app router), host mapping from spec section 4.1', derived_fields: ['route', 'file', 'api_calls_best_effort (one level of imports, regex)'], not_derived: ['required plan', 'required flags', 'loading/empty/error/forbidden states', 'mobile layout status'], principal_hint_is_heuristic: true },
    apps: Object.values(apps).sort(by('app')),
  };
}

// ---------- routes ----------
function buildRoutes() {
  const rows = []; const mounts = []; const manual = [];
  const fileInfo = new Map();
  for (const w of ROUTE_WORKERS) {
    for (const f of walk(join(ROOT, 'workers', w, 'src'), (p) => /\.ts$/.test(p) && !isTest(rel(p)))) {
      const text = read(f);
      const imports = new Map();
      for (const m of text.matchAll(/import\s+(?:(\w+)|\{([^}]*)\})\s+from\s+['"](\.[^'"]*)['"]/g)) {
        const names = m[1] ? [m[1]] : m[2].split(',').map((s) => s.trim().split(/\s+as\s+/).pop()).filter(Boolean);
        for (const n of names) imports.set(n, resolve(dirname(f), m[3]));
      }
      fileInfo.set(f, { worker: w, imports, text });
      for (const m of text.matchAll(/\b(?:url\.pathname|pathname|path)\s*(===|\.startsWith\()\s*(["'`])(\/[^"'`\n]*)\2/g)) manual.push({ worker: w, kind: m[1] === '===' ? 'exact' : 'prefix', path: m[3], file: rel(f), line: lineOf(text, m.index) });
      const re = /(?:^|[^\w.$])([A-Za-z_$][\w$]*)\s*\.\s*(get|post|put|patch|delete|all|route)\(\s*(["'`])([^"'`\n]*)\3(?:\s*,\s*([A-Za-z_$][\w$]*))?/g;
      for (const m of text.matchAll(re)) {
        const [, variable, method, , path, target] = m;
        const idx = m.index + m[0].indexOf(variable);
        if (method === 'route') { mounts.push({ worker: w, file: f, line: lineOf(text, idx), variable, prefix: path, target: target ?? null }); continue; }
        if (!(path.startsWith('/') || path === '*')) continue;
        rows.push({ worker: w, method: method.toUpperCase(), path, router_var: variable, file: rel(f), line: lineOf(text, idx), _abs: f });
      }
    }
  }
  // Resolve mount prefixes: in-file router variable, or imported router file (heuristic).
  const prefixByFileVar = new Map(); const prefixByFile = new Map();
  for (let pass = 0; pass < 4; pass++) {
    for (const m of mounts) {
      if (!m.target) continue;
      const info = fileInfo.get(m.file);
      const parentPrefix = (prefixByFile.get(m.file) ?? '') + (prefixByFileVar.get(`${m.file}#${m.variable}`) ?? '');
      const full = parentPrefix + m.prefix;
      const imp = info.imports.get(m.target);
      if (imp) {
        const g = [imp, `${imp}.ts`, join(imp, 'index.ts')].find((c) => fileInfo.has(c));
        if (g) prefixByFile.set(g, full);
      } else if (new RegExp(`\\b${m.target}\\b\\s*=`).test(info.text)) prefixByFileVar.set(`${m.file}#${m.target}`, full);
    }
  }
  const hints = (p) => [/\/health|\/ping|\/ready/.test(p) && 'health', /\/internal\//.test(p) && 'internal', /webhook/.test(p) && 'webhook', /\/(login|register|signup|reset-password|request-password-reset|verify)/.test(p) && 'auth-flow', /\/public\b|\/p\//.test(p) && 'public'].filter(Boolean);
  const out = rows.map((r) => {
    const prefix = (prefixByFile.get(r._abs) ?? '') + (prefixByFileVar.get(`${r._abs}#${r.router_var}`) ?? '');
    const effective = (prefix + r.path).replace(/\/{2,}/g, '/');
    const { _abs, ...rest } = r;
    return { ...rest, ...(prefix ? { effective_path: effective, mount_prefix: prefix } : {}), hints: hints(effective) };
  }).sort(by('worker', 'path', 'method', 'file')).sort((a, b) => cmp(a.worker, b.worker) || cmp(a.effective_path ?? a.path, b.effective_path ?? b.path) || cmp(a.method, b.method) || cmp(a.file, b.file) || a.line - b.line);
  const counts = Object.fromEntries(ROUTE_WORKERS.map((w) => [w, out.filter((r) => r.worker === w).length]));
  return {
    _meta: { source: 'regex over workers/{' + ROUTE_WORKERS.join(',') + '}/src non-test .ts: <var>.<method>("/path")', counts, total: out.length, limitations: ['manual pathname dispatch (non-Hono) is listed separately under manual_dispatch (method unknown)', 'dynamic paths (loops over arrays, template strings) are not captured', 'mount prefixes resolved heuristically (in-file router var or imported router file)', 'middleware chain, principal, rate-limit key, upstream and public-router reachability are not derived (NQA05)'], hints_are_heuristic: true },
    mounts: mounts.map((m) => ({ worker: m.worker, file: `${rel(m.file)}:${m.line}`, prefix: m.prefix, target: m.target })).sort(by('worker', 'file')),
    manual_dispatch: manual.sort((a, b) => cmp(a.worker, b.worker) || cmp(a.path, b.path) || cmp(a.file, b.file) || a.line - b.line),
    routes: out,
  };
}

// ---------- state machines ----------
function buildStateMachines() {
  const files = walk(join(ROOT, 'infra/migrations'), (p) => p.endsWith('.sql'));
  const tables = new Map();
  const touch = (name) => { if (!tables.has(name)) tables.set(name, { table: name, columns: {}, migrations: new Set(), outbox: /_outbox\b/.test(name) }); return tables.get(name); };
  for (const f of files) {
    const text = read(f); const base = basename(f);
    for (const m of text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)["`]?\s*\(/gi)) {
      let depth = 1; let i = m.index + m[0].length; const start = i;
      while (i < text.length && depth) { if (text[i] === '(') depth++; else if (text[i] === ')') depth--; i++; }
      const body = text.slice(start, i - 1);
      const t = touch(m[1]);
      for (const cm of body.matchAll(/(?:^|[,(\n])\s*["`]?((?:\w*_)?(?:status|state))["`]?\s+(?:TEXT|INTEGER|VARCHAR\w*)([^,\n]*)/gi)) {
        const col = cm[1]; const rest = cm[2];
        const def = /DEFAULT\s+('(?:[^']*)'|\w+)/i.exec(rest)?.[1]?.replace(/'/g, '') ?? null;
        const entry = (t.columns[col] ??= { values: null, default: def, defined_in: base });
        const chk = new RegExp(`${col}\\s+IN\\s*\\(([^)]*)\\)`, 'i').exec(body);
        if (chk) { entry.values = [...chk[1].matchAll(/'([^']*)'/g)].map((x) => x[1]); entry.default = def ?? entry.default; entry.defined_in = base; }
      }
      t.migrations.add(base);
    }
    for (const m of text.matchAll(/ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+ADD\s+COLUMN\s+["`]?((?:\w*_)?(?:status|state))["`]?\s+(?:TEXT|INTEGER)([^;\n]*)/gi)) {
      const t = touch(m[1]); const col = m[2];
      const chk = new RegExp(`IN\\s*\\(([^)]*)\\)`, 'i').exec(m[3]);
      t.columns[col] = { values: chk ? [...chk[1].matchAll(/'([^']*)'/g)].map((x) => x[1]) : (t.columns[col]?.values ?? null), default: /DEFAULT\s+('[^']*'|\w+)/i.exec(m[3])?.[1]?.replace(/'/g, '') ?? null, defined_in: base };
      t.migrations.add(base);
    }
  }
  const list = [...tables.values()].filter((t) => Object.keys(t.columns).length || t.outbox)
    .map((t) => ({ table: t.table, outbox: t.outbox, state_columns: Object.entries(t.columns).sort(([a], [b]) => cmp(a, b)).map(([column, v]) => ({ column, allowed_values: v.values, default: v.default, defined_in: v.defined_in })), migrations: [...t.migrations].sort() }))
    .sort(by('table'));
  return {
    _meta: { source: 'infra/migrations/*.sql CREATE TABLE / ALTER TABLE ADD COLUMN', counts: { tables_with_state_columns: list.filter((t) => t.state_columns.length).length, outbox_tables: list.filter((t) => t.outbox).length, with_check_values: list.filter((t) => t.state_columns.some((c) => c.allowed_values)).length }, limitations: ['allowed_values is null when no inline CHECK(col IN (...)) exists (enforced in code only)', 'later table rebuilds may change CHECK lists; the first definition seen in migration order is overwritten by later ones', 'transitions, triggers and reconcilers are not derived (NQA09)'] },
    known_machines_from_spec_4_4_unverified: ['Space (provisioning -> active | error -> recovering -> active)', 'Project', 'thread/session', 'run/task (goal DAG)', 'approval', 'provisioning outbox', 'erasure outbox', 'product-auth-email outbox', 'builder password-reset outbox', 'notification delivery attempts', 'billing reservations (reserved -> settled | released | unknown)', 'STT/LLM usage holds', 'template installation lifecycle', 'workspace cleanup'],
    tables: list,
  };
}

// ---------- externals ----------
const EXTERNALS = [
  { id: 'openrouter', name: 'OpenRouter (chat, STT)', patterns: ['openrouter\\.ai', 'OPENROUTER_'], credential_location: 'secret OPENROUTER_API_KEY (agents/billing)' },
  { id: 'cloudflare-workers-ai', name: 'Cloudflare Workers AI', patterns: ['env\\.AI\\.run', 'Workers AI'], credential_location: 'AI binding' },
  { id: 'cloudflare-ai-gateway', name: 'Cloudflare AI Gateway', patterns: ['gateway\\.ai\\.cloudflare\\.com', 'NAELAO_GATEWAY_ID', 'AI_GATEWAY'], credential_location: 'vars NAELAO_ACCOUNT_ID / NAELAO_GATEWAY_ID' },
  { id: 'cloudflare-email-service', name: 'Cloudflare Email Service (binding and SMTP)', patterns: ['send_email', 'EMAIL_SENDING_DOMAIN', 'env\\.EMAIL\\b', 'SEND_EMAIL'], credential_location: 'send_email binding / secrets' },
  { id: 'cloudflare-email-routing', name: 'Cloudflare Email Routing', patterns: ['EMAIL_INGRESS_DOMAIN', 'email\\(message', 'ForwardableEmailMessage'], credential_location: 'zone email routing rules' },
  { id: 'whop', name: 'Whop (checkout, webhooks)', patterns: ['whop', 'WHOP_'], credential_location: 'secrets WHOP_*' },
  { id: 'lemonsqueezy', name: 'Lemon Squeezy (dormant)', patterns: ['lemonsqueezy', 'LEMON_SQUEEZY', 'LEMONSQUEEZY'], credential_location: 'secrets LEMON*' },
  { id: 'cohere', name: 'Cohere (knowledge)', patterns: ['cohere', 'COHERE_'], credential_location: 'secret COHERE_API_KEY' },
  { id: 'telnyx', name: 'Telnyx', patterns: ['telnyx', 'TELNYX_'], credential_location: 'secrets TELNYX_*' },
  { id: 'whatsapp', name: 'WhatsApp', patterns: ['whatsapp', 'WHATSAPP_'], credential_location: 'connector credentials' },
  { id: 'slack', name: 'Slack', patterns: ['slack\\.com', 'SLACK_'], credential_location: 'connector credentials / secrets SLACK_*' },
  { id: 'discord', name: 'Discord', patterns: ['discord\\.com', 'DISCORD_'], credential_location: 'connector credentials / secrets DISCORD_*' },
  { id: 'browser-rendering', name: 'Cloudflare Browser Rendering', patterns: ['BROWSER\\b.*puppeteer', '@cloudflare/puppeteer', 'browser rendering'], credential_location: 'browser binding' },
  { id: 'containers', name: 'Cloudflare Containers', patterns: ['@cloudflare/containers', 'extends Container\\b', '\\[\\[containers\\]\\]', 'Cloudflare Container'], credential_location: 'containers binding' },
  { id: 'agentmail', name: 'AgentMail', patterns: ['agentmail', 'AGENTMAIL_'], credential_location: 'secrets AGENTMAIL_*' },
  { id: 'higgsfield', name: 'Higgsfield', patterns: ['higgsfield', 'HIGGSFIELD_'], credential_location: 'BYO credentials' },
  { id: 'gumroad', name: 'Gumroad', patterns: ['gumroad'], credential_location: 'connector credentials' },
];
function buildExternals() {
  const files = ['workers', 'packages', 'apps'].flatMap((d) => walk(join(ROOT, d), (p) => /\.(ts|tsx|mjs|js|toml)$/.test(p) && !isTest(rel(p)) && !/\.d\.ts$/.test(p)));
  const list = EXTERNALS.map((e) => {
    const re = new RegExp(e.patterns.join('|'), 'i');
    const hits = [];
    for (const f of files) { const text = read(f); const m = re.exec(text); if (m) { let n = 0; const g = new RegExp(re.source, 'gi'); while (g.exec(text)) n++; hits.push({ file: rel(f), first_line: lineOf(text, m.index), matches: n }); } }
    hits.sort(by('file'));
    const MAX = 40;
    return { id: e.id, name: e.name, credential_location: e.credential_location, referenced_in_files: hits.length, files: hits.slice(0, MAX), files_truncated: Math.max(0, hits.length - MAX), failure_modes: null, timeout: null, retry_policy: null, idempotency: null, user_visible_failure_message: null };
  }).sort(by('id'));
  return { _meta: { source: 'static list from spec section 4.6 plus grep of workers/packages/apps (non-test)', todo: 'failure_modes/timeout/retry_policy/idempotency/user_visible_failure_message are null until filled by NQA06-NQA10; credential_location is a spec-derived hint, not verified' }, externals: list };
}

// ---------- frontends NEXT_PUBLIC ----------
function frontendVars() {
  const out = [];
  for (const app of dirs(join(ROOT, 'apps'))) {
    const files = walk(join(ROOT, 'apps', app), (p) => /\.(tsx?|mjs|js|toml|json|env\w*)$/.test(p) && !isTest(rel(p)) && !/(tsbuildinfo|package\.json)$/.test(p));
    const seen = new Map();
    for (const f of files) for (const m of read(f).matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)) { const k = `${m[0]}`; if (!seen.has(k)) seen.set(k, rel(f)); }
    for (const [name, file] of seen) out.push({ app, name, first_seen: file });
  }
  return out.sort(by('app', 'name'));
}

// ---------- assemble ----------
export function generate() {
  fileCache.clear();
  const w = buildWorkerInventories();
  const routes = buildRoutes();
  const files = {
    'pages.json': buildPages(),
    'routes.json': routes,
    'workers.json': { _meta: { source: 'workers/*/wrangler.toml (top-level, [env.staging], [env.production])', note: 'script_name ending (derived) means no explicit name in that env; wrangler would use <name>-<env>', baseline_deployed_source: 'spec section 4.2 (static)', count: w.workers.length, with_missing_env_sections: w.workers.filter((x) => x.missing_env_sections.length).map((x) => x.worker) }, workers: w.workers },
    'bindings.json': { _meta: { source: 'workers/*/wrangler.toml', rows: w.bindings.length, note: 'KV/D1 ids are not emitted; only presence' }, service_edges: w.serviceEdges, bindings: w.bindings },
    'queues.json': { _meta: { source: 'workers/*/wrangler.toml queues.producers/consumers', rows: w.queues.length }, queues: w.queues },
    'crons.json': { _meta: { source: 'workers/*/wrangler.toml triggers.crons', rows: w.crons.length }, crons: w.crons },
    'config.json': { _meta: { source: 'wrangler.toml vars; secrets from "wrangler secret put" comments and heuristic Env-interface scan (secret_candidate)', rows: w.config.length, todo: 'required/optional/feature-gated classification moves to infra/environment/required-config.json (NQA04)' }, workers: w.config, frontend_build_vars: frontendVars() },
    'state-machines.json': buildStateMachines(),
    'externals.json': buildExternals(),
  };
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, render(v)]));
}

// ---------- check / write ----------
function diffSummary(name, a, b) {
  const al = a.split('\n'); const bl = b.split('\n'); const A = new Set(al); const B = new Set(bl);
  const removed = al.filter((l) => !B.has(l)); const added = bl.filter((l) => !A.has(l));
  return `${name}: ${removed.length} line(s) only in committed, ${added.length} only in generated\n` +
    removed.slice(0, 5).map((l) => `  - ${l.trim().slice(0, 160)}`).join('\n') + (removed.length ? '\n' : '') +
    added.slice(0, 5).map((l) => `  + ${l.trim().slice(0, 160)}`).join('\n');
}

// ---------- live drift (read-only) ----------
function wr(args) {
  const r = spawnSync('npx', ['--no-install', 'wrangler', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: (r.stderr ?? '').slice(0, 500) };
}
function live(envName) {
  if (!['staging', 'production'].includes(envName)) { console.error('--live requires staging|production'); process.exit(2); }
  const ws = loadWorkers(); const drift = { env: envName, workers: [], summary: {} };
  for (const w of ws) {
    const c = scopeConfig(w, envName);
    const entry = { worker: w.dir, script_name: c ? scriptName(w, envName) : null, declared_in_toml: !!c, baseline_deployed: BASELINE_DEPLOYED_WORKERS.includes(w.dir) };
    if (!c) { entry.finding = 'no env section in wrangler.toml'; drift.workers.push(entry); continue; }
    const name = entry.script_name.replace(' (derived)', '');
    const dep = wr(['deployments', 'list', '--name', name, '--json']);
    if (dep.ok) { try { const d = JSON.parse(dep.stdout); entry.deployed = Array.isArray(d) && d.length > 0; entry.latest_deployment = Array.isArray(d) && d.length ? { id: d[d.length - 1].id ?? null, created_on: d[d.length - 1].created_on ?? null, versions: (d[d.length - 1].versions ?? []).map((v) => ({ version_id: v.version_id, percentage: v.percentage })) } : null; } catch { entry.deployed = null; entry.deployments_parse_error = true; } }
    else { entry.deployed = false; entry.deployments_error = dep.stderr; }
    if (entry.deployed) {
      const sec = wr(['secret', 'list', '--name', name, '--format', 'json']);
      if (sec.ok) { try { entry.live_secret_names = JSON.parse(sec.stdout).map((s) => s.name).sort(); } catch { entry.secret_parse_error = true; } } else entry.secrets_error = sec.stderr;
      const declared = secretsFromComments(w);
      if (entry.live_secret_names) { entry.declared_secrets_missing_live = declared.filter((s) => !entry.live_secret_names.includes(s)); entry.live_secrets_not_declared = entry.live_secret_names.filter((s) => !declared.includes(s)); }
    }
    entry.routes_declared = [...arr(c.routes), ...arr(c.route)].map(routeStr);
    entry.routes_note = 'live route/custom-domain comparison requires the Cloudflare API (zone/account ids); not queried here';
    drift.workers.push(entry);
  }
  drift.summary = { checked: drift.workers.length, deployed: drift.workers.filter((x) => x.deployed).length, baseline_deployed_but_not_live: drift.workers.filter((x) => x.baseline_deployed && x.deployed === false).map((x) => x.worker), live_but_not_baseline: drift.workers.filter((x) => x.deployed && !x.baseline_deployed).map((x) => x.worker), missing_env_section: drift.workers.filter((x) => !x.declared_in_toml).map((x) => x.worker) };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `drift-${envName}.json`), render(drift));
  console.log(`wrote drift-${envName}.json`);
}

function main(argv) {
  const li = argv.indexOf('--live');
  if (li >= 0) return live(argv[li + 1]);
  const files = generate();
  if (argv.includes('--check')) {
    const problems = [];
    for (const [name, text] of Object.entries(files)) {
      const p = join(OUT, name);
      if (!existsSync(p)) { problems.push(`${name}: missing (run node infra/scripts/quality-inventory.mjs)`); continue; }
      const cur = readFileSync(p, 'utf8');
      if (cur !== text) problems.push(diffSummary(name, cur, text));
    }
    if (problems.length) { console.error(`inventory out of date:\n${problems.join('\n')}\nRun: node infra/scripts/quality-inventory.mjs`); process.exit(1); }
    console.log(`inventory up to date (${Object.keys(files).length} files)`);
    return;
  }
  mkdirSync(OUT, { recursive: true });
  for (const [name, text] of Object.entries(files)) { writeFileSync(join(OUT, name), text); console.log(`wrote docs/quality/inventory/${name} (${text.length} bytes)`); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
