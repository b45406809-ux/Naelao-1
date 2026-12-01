// Deploy preflight core (NQA04, spec 6.3). Pure functions over a repo root (the real repo or a
// fixture directory) plus an optional `live` snapshot. No network here; see live-fetch.mjs.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseToml } from '../quality-inventory/toml.mjs';

export const ENVS = ['staging', 'production'];
const SECRETISH = /(_SECRET|_TOKEN|_API_KEY|_PASSWORD|_PRIVATE_KEY)$/;

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

export function loadRepo(root) {
  const cfgPath = join(root, 'infra/environment/required-config.json');
  if (!existsSync(cfgPath)) throw new Error(`missing ${cfgPath}`);
  const config = readJson(cfgPath);
  const workers = {};
  const wdir = join(root, 'workers');
  if (existsSync(wdir)) {
    for (const d of readdirSync(wdir).sort()) {
      const p = join(wdir, d, 'wrangler.toml');
      if (!existsSync(p)) continue;
      const text = readFileSync(p, 'utf8');
      workers[d] = { dir: d, toml: parseToml(text), text };
    }
  }
  const workflows = {};
  const fdir = join(root, '.github/workflows');
  if (existsSync(fdir)) for (const f of readdirSync(fdir)) if (/\.ya?ml$/.test(f)) workflows[f] = readFileSync(join(fdir, f), 'utf8');
  return { root, config, workers, workflows };
}

export const scriptName = (w, env) => w.toml.env?.[env]?.name ?? `${w.toml.name}-${env}`;
const scope = (w, env) => w.toml.env?.[env];

export function bindingNames(c) {
  const o = [];
  const add = (k, f) => { for (const x of arr(c[k])) if (x?.[f]) o.push(x[f]); };
  add('d1_databases', 'binding'); add('kv_namespaces', 'binding'); add('r2_buckets', 'binding'); add('services', 'binding');
  add('analytics_engine_datasets', 'binding'); add('worker_loaders', 'binding'); add('send_email', 'name'); add('workflows', 'binding');
  add('vectorize', 'binding'); add('hyperdrive', 'binding');
  for (const x of arr(c.queues?.producers)) o.push(x.binding);
  for (const x of arr(c.durable_objects?.bindings)) o.push(x.name);
  if (c.ai?.binding) o.push(c.ai.binding);
  if (c.browser?.binding) o.push(c.browser.binding);
  return o;
}

/** Secret names a worker is documented to use (config + `wrangler secret put NAME` comments). */
export function knownSecrets(repo, name) {
  const s = new Set();
  const cw = repo.config.workers?.[name]?.secrets ?? {};
  for (const n of arr(cw.required)) s.add(n);
  for (const g of arr(cw.any_of)) for (const n of g) s.add(n);
  for (const n of Object.keys(cw.feature_gated ?? {})) s.add(n);
  for (const n of arr(cw.optional)) s.add(n);
  const w = repo.workers[name];
  if (w) for (const m of w.text.matchAll(/wrangler secret put ([A-Z][A-Z0-9_]+)/g)) s.add(m[1]);
  return s;
}

const row = (check, subject, status, detail, defect = '') => ({ check, subject, status, detail, defect });

function trackedWorkers(repo, only) {
  const names = Object.keys(repo.config.workers ?? {});
  return only ? names.filter((n) => n === only) : names;
}

// ---------------------------------------------------------------- static checks
export function staticChecks(repo, env, { worker, deploy = false, buildEnv, processEnv = {} } = {}) {
  const out = [];
  const cfg = repo.config;
  const names = trackedWorkers(repo, worker);
  if (worker && !names.length) out.push(row('worker-known', worker, 'fail', `no entry for worker "${worker}" in required-config.json`));

  const scriptNames = new Set();
  for (const w of Object.values(repo.workers)) scriptNames.add(scriptName(w, env));
  const external = cfg.external_services ?? {};

  for (const n of names) {
    const w = repo.workers[n];
    const wc = cfg.workers[n];
    if (!w) { out.push(row('wrangler-toml', `${n}/${env}`, 'fail', `workers/${n}/wrangler.toml missing`)); continue; }
    const c = scope(w, env);
    if (!c) { out.push(row('env-section', `${n}/${env}`, 'fail', `no [env.${env}] section in wrangler.toml`)); continue; }
    const vars = c.vars ?? {};
    const sub = `${n}/${env}`;

    // D-018: empty or required-missing vars
    const reqVars = wc[env]?.vars?.required ?? [];
    const missing = reqVars.filter((v) => !(v in vars));
    const empty = reqVars.filter((v) => v in vars && String(vars[v]).trim() === '');
    const allowEmpty = new Set(wc.vars_allow_empty ?? []);
    const strayEmpty = Object.keys(vars).filter((v) => String(vars[v]).trim() === '' && !reqVars.includes(v) && !allowEmpty.has(v));
    const bad = [...missing.map((v) => `${v} (missing)`), ...empty.map((v) => `${v} (empty)`), ...strayEmpty.map((v) => `${v} (empty, not allow-listed)`)];
    out.push(bad.length ? row('vars-nonempty', sub, 'fail', bad.join(', '), 'D-018') : row('vars-nonempty', sub, 'pass', `${reqVars.length} required vars non-empty`));

    // D-018: a var that shadows a secret name blocks the secret
    const known = knownSecrets(repo, n);
    const clash = Object.keys(vars).filter((v) => known.has(v) || (SECRETISH.test(v) && String(vars[v]).trim() === ''));
    out.push(clash.length ? row('secret-not-var', sub, 'fail', `declared as var but is a secret: ${clash.join(', ')}`, 'D-018') : row('secret-not-var', sub, 'pass', 'no secret name declared as a var'));

    // bindings declared
    const declared = new Set(bindingNames(c));
    const reqB = wc[env]?.bindings?.required ?? [];
    const mb = reqB.filter((b) => !declared.has(b));
    out.push(mb.length ? row('bindings-declared', sub, 'fail', `not declared in [env.${env}]: ${mb.join(', ')}`) : row('bindings-declared', sub, 'pass', `${reqB.length} required bindings declared`));

    // callee scripts for service bindings
    const callees = arr(c.services).map((s) => s.service).filter(Boolean);
    const unknown = callees.filter((s) => !scriptNames.has(s) && !(s in external));
    out.push(unknown.length ? row('service-callees', sub, 'fail', `callee script not in repo or external_services: ${unknown.join(', ')}`) : row('service-callees', sub, 'pass', `${callees.length} service bindings resolve to repo workers`));
  }

  // D-015: an email provider must be bound
  const em = cfg.email;
  if (em && (!worker || worker === em.worker)) {
    const w = repo.workers[em.worker];
    const c = w && scope(w, env);
    const has = c && bindingNames(c).includes(em.binding) && arr(c.send_email).some((x) => x.name === em.binding);
    out.push(has ? row('email-binding', `${em.worker}/${env}`, 'pass', `[[send_email]] ${em.binding} declared`) : row('email-binding', `${em.worker}/${env}`, 'fail', `no [[env.${env}.send_email]] name="${em.binding}"; mail would depend on ${em.fallback_secret} alone`, 'D-015'));
  }

  // D-019 (static half): domains meant to be declared in toml need a route/custom_domain there
  for (const d of cfg.domains?.[env] ?? []) {
    if (d.declared_in !== 'toml') continue;
    if (worker && worker !== d.worker) continue;
    const w = repo.workers[d.worker];
    const c = w && scope(w, env);
    const ok = c && arr(c.routes).some((r) => (typeof r === 'string' ? r : r.pattern)?.startsWith(d.hostname));
    out.push(ok ? row('domain-declared', d.hostname, 'pass', `route in ${d.worker} [env.${env}]`) : row('domain-declared', d.hostname, 'fail', `${d.worker} [env.${env}] has no route/custom_domain for ${d.hostname}; a bare CNAME to a workers_dev=false worker returns 522`, 'D-019'));
  }

  // frontends (D-020)
  const fronts = Object.keys(cfg.frontends ?? {}).filter((f) => !worker || worker === f);
  if (!worker || fronts.length) for (const f of fronts) out.push(...frontendChecks(repo, env, f, buildEnv, processEnv));

  // D-008: agents deploy path
  if (!worker || worker === 'agents') out.push(...agentsPathChecks(repo, env, deploy, processEnv, worker));
  return out;
}

function splitSteps(text) {
  const idx = [...text.matchAll(/^\s*- (?:name|uses|id|run):/gm)].map((m) => m.index);
  return idx.map((s, i) => text.slice(s, idx[i + 1] ?? text.length));
}

/** Names NEXT_PUBLIC_* exported to builds of each app, per workflow file. */
export function workflowBuildEnv(text) {
  const apps = {};
  for (const step of splitSteps(text)) {
    const keys = [...step.matchAll(/^\s*(NEXT_PUBLIC_[A-Z0-9_]+):\s*(.*)$/gm)].map((m) => [m[1], m[2].trim()]);
    if (!keys.length) continue;
    for (const m of step.matchAll(/--filter @naelao\/([\w-]+)/g)) {
      apps[m[1]] ??= {};
      for (const [k, v] of keys) apps[m[1]][k] = v;
    }
  }
  return apps;
}

function frontendChecks(repo, env, app, buildEnv, processEnv) {
  const spec = repo.config.frontends[app]?.env?.[env] ?? {};
  const out = [];
  const wfFile = repo.config.frontends[app]?.workflows?.[env];
  let source; let values;
  if (buildEnv?.[app]) { source = 'build-env file'; values = buildEnv[app]; }
  else if (Object.keys(processEnv).some((k) => k.startsWith('NEXT_PUBLIC_'))) { source = 'process env'; values = Object.fromEntries(Object.entries(processEnv).filter(([k]) => k.startsWith('NEXT_PUBLIC_'))); }
  else if (wfFile && repo.workflows[wfFile]) { source = `workflow ${wfFile}`; values = workflowBuildEnv(repo.workflows[wfFile])[app]; }
  else { source = 'none'; values = undefined; }
  const sub = `${app}/${env}`;
  if (!values) { out.push(row('frontend-env', sub, 'fail', `no build env found for ${app} (looked at ${source}${wfFile ? `, ${wfFile}` : ''}); every NEXT_PUBLIC_* would be baked as undefined`, 'D-020')); return out; }
  const literal = source === 'workflow ' + wfFile; // workflow values are expressions; check presence only
  const problems = [];
  for (const [name, rule] of Object.entries(spec)) {
    if (rule.required === false) continue;
    const v = values[name];
    if (v === undefined || String(v).trim() === '') { problems.push(`${name} missing`); continue; }
    if (literal) continue;
    if (rule.value && v !== rule.value) problems.push(`${name}=${v} (expected ${rule.value})`);
    else if (rule.pattern && !new RegExp(rule.pattern).test(v)) problems.push(`${name}=${v} (expected /${rule.pattern}/)`);
  }
  out.push(problems.length ? row('frontend-env', sub, 'fail', `${problems.join('; ')} [${source}]`, 'D-020') : row('frontend-env', sub, 'pass', `${Object.keys(spec).filter((k) => spec[k].required !== false).length} NEXT_PUBLIC_* present [${source}${literal ? ', presence only' : ''}]`));
  return out;
}

function agentsPathChecks(repo, env, deploy, processEnv, worker) {
  const out = [];
  const offenders = [];
  for (const [file, text] of Object.entries(repo.workflows)) {
    for (const step of splitSteps(text)) {
      if (!/wrangler\s+deploy/.test(step)) continue;
      const touchesAgents = /workers\/agents\/wrangler\.toml/.test(step) || /WORKERS=\([^)]*\bagents\b/s.test(step);
      if (touchesAgents && !/deploy-agents\.sh/.test(step) && !/WORKFLOW_BUILD_ID/.test(step)) offenders.push(file);
    }
  }
  const uniq = [...new Set(offenders)];
  if (!worker) out.push(uniq.length ? row('agents-deploy-path', 'workflows', 'fail', `wrangler deploys agents without WORKFLOW_BUILD_ID (use infra/scripts/deploy-agents.sh): ${uniq.join(', ')}`, 'D-008') : row('agents-deploy-path', 'workflows', 'pass', 'no workflow deploys agents outside deploy-agents.sh'));
  if (deploy) {
    const ok = processEnv.NAELAO_DEPLOY_VIA === 'deploy-agents.sh';
    out.push(ok ? row('agents-entrypoint', `agents/${env}`, 'pass', 'invoked via deploy-agents.sh') : row('agents-entrypoint', `agents/${env}`, 'fail', 'agents must be deployed with infra/scripts/deploy-agents.sh (WORKFLOW_BUILD_ID pin); NAELAO_DEPLOY_VIA marker absent', 'D-008'));
  }
  return out;
}

// ---------------------------------------------------------------- live checks
/** `live` shape: {secrets:{script:[names]}, scripts:[names], domains:[{hostname,target}], houseOrg:[{tenant_id,plan_tier,status}], errors:{key:msg}, env:{...}} */
export function liveChecks(repo, env, live, { worker } = {}) {
  const out = [];
  const cfg = repo.config;
  const err = live.errors ?? {};
  const scripts = new Set(live.scripts ?? []);

  for (const n of trackedWorkers(repo, worker)) {
    const w = repo.workers[n]; if (!w) continue;
    const sn = scriptName(w, env);
    const sec = cfg.workers[n].secrets ?? {};
    if (err.scripts) out.push(row('deployed', sn, 'fail', `cannot list scripts: ${err.scripts}`));
    else out.push(scripts.has(sn) ? row('deployed', sn, 'pass', 'script exists') : row('deployed', sn, 'fail', 'script not deployed (agents<->artifact cycle? see cycle_placeholders)'));
    const haveReq = arr(sec.required).length || arr(sec.any_of).length;
    if (!haveReq) continue;
    if (err[`secrets:${sn}`]) { out.push(row('secrets', sn, 'fail', `cannot list secrets: ${err[`secrets:${sn}`]}`)); continue; }
    const have = new Set(live.secrets?.[sn] ?? []);
    if (!live.secrets?.[sn] && !scripts.has(sn)) { out.push(row('secrets', sn, 'fail', 'no secret list (script not deployed)')); continue; }
    const missing = arr(sec.required).filter((s) => !have.has(s));
    const anyMiss = arr(sec.any_of).filter((g) => !g.some((s) => have.has(s))).map((g) => `one of ${g.join('|')}`);
    const defect = missing.concat(anyMiss).some((m) => /NAELAO_DASHBOARD_TENANT_ID/.test(m)) ? 'D-002' : missing.concat(anyMiss).some((m) => /OPENROUTER_API_KEY/.test(m)) ? 'D-012' : 'D-018';
    out.push([...missing, ...anyMiss].length ? row('secrets', sn, 'fail', `missing: ${[...missing, ...anyMiss].join(', ')}`, defect) : row('secrets', sn, 'pass', `${arr(sec.required).length + arr(sec.any_of).length} required secrets present`));
  }

  // custom domains (D-019)
  if (!worker) for (const d of cfg.domains?.[env] ?? []) {
    if (err.domains) { out.push(row('custom-domain', d.hostname, 'fail', `cannot list domains: ${err.domains}`, 'D-019')); continue; }
    const hit = (live.domains ?? []).find((x) => x.hostname === d.hostname);
    if (!hit && d.declared_in === 'toml' && !live.routesChecked) out.push(row('custom-domain', d.hostname, 'warn', 'route declared in wrangler.toml; set CLOUDFLARE_ZONE_ID to verify it live', 'D-019'));
    else if (!hit) out.push(row('custom-domain', d.hostname, d.required === false ? 'warn' : 'fail', 'not attached as a Workers custom domain, Pages domain or route', 'D-019'));
    else if (d.target && hit.target && hit.target !== d.target) out.push(row('custom-domain', d.hostname, 'fail', `points at ${hit.target}, expected ${d.target}`, 'D-019'));
    else out.push(row('custom-domain', d.hostname, 'pass', `-> ${hit.target ?? 'attached'}`));
  }

  // house org (D-010, D-002)
  const ho = cfg.house_org;
  if (ho && !worker) {
    if (err.houseOrg) out.push(row('house-org', env, 'fail', `cannot query D1: ${err.houseOrg}`, 'D-010'));
    else {
      const r = (live.houseOrg ?? [])[0];
      if (!r) out.push(row('house-org', env, 'fail', `no product "${ho.product_slug}" (or its org) in D1`, 'D-010'));
      else {
        const bad = [];
        if (r.status !== ho.status) bad.push(`org status ${r.status}`);
        if (!ho.plan_tiers_allowed.includes(r.plan_tier)) bad.push(`plan_tier ${r.plan_tier} not in ${ho.plan_tiers_allowed.join('|')}`);
        out.push(bad.length ? row('house-org', env, 'fail', bad.join('; '), 'D-010') : row('house-org', env, 'pass', `org ${r.tenant_id} plan ${r.plan_tier}`));
        const want = live.env?.NAELAO_DASHBOARD_TENANT_ID;
        if (want == null) out.push(row('dashboard-tenant', env, 'warn', 'NAELAO_DASHBOARD_TENANT_ID value is write-only; export it in this shell to compare with the house org id', 'D-002'));
        else out.push(want === r.tenant_id ? row('dashboard-tenant', env, 'pass', 'matches house org id') : row('dashboard-tenant', env, 'fail', `${want} != house org ${r.tenant_id}`, 'D-002'));
      }
    }
  }
  return out;
}

export function render(rows) {
  const w = (k, min) => Math.max(min, ...rows.map((r) => String(r[k]).length));
  const wc = w('check', 5); const ws = w('subject', 7);
  const lines = [`${'STATUS'.padEnd(6)}  ${'CHECK'.padEnd(wc)}  ${'SUBJECT'.padEnd(ws)}  DEFECT  DETAIL`];
  for (const r of rows) lines.push(`${r.status.toUpperCase().padEnd(6)}  ${r.check.padEnd(wc)}  ${r.subject.padEnd(ws)}  ${(r.defect || '-').padEnd(5)}   ${r.detail}`);
  const f = rows.filter((r) => r.status === 'fail').length;
  lines.push('', `${rows.length} checks, ${rows.filter((r) => r.status === 'pass').length} pass, ${rows.filter((r) => r.status === 'warn').length} warn, ${f} fail`);
  return lines.join('\n');
}
