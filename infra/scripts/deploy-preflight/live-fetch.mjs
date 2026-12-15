// Live (read-only) snapshot for deploy preflight. Never writes: `wrangler secret list`, Cloudflare
// API GETs, and one SELECT via `wrangler d1 execute --remote`. Failures are recorded per key in
// `errors` so the matching check fails closed instead of being skipped.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { scriptName } from './lib.mjs';

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const msg = (e) => String(e?.stderr || e?.message || e).split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);

function wrangler(root, args) {
  return execFileSync('npx', ['wrangler', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
}

export function houseOrgSql(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('bad product slug');
  return `SELECT p.tenant_id AS tenant_id, o.plan_tier AS plan_tier, o.status AS status FROM products p LEFT JOIN orgs o ON o.id = p.tenant_id WHERE p.product_slug = '${slug}' LIMIT 1`;
}

export async function fetchLive(repo, env, { worker, processEnv = process.env } = {}) {
  const cfg = repo.config; const root = repo.root;
  const live = { secrets: {}, scripts: [], domains: [], houseOrg: [], errors: {}, env: { NAELAO_DASHBOARD_TENANT_ID: processEnv.NAELAO_DASHBOARD_TENANT_ID } };
  const token = processEnv.CLOUDFLARE_API_TOKEN;
  const account = processEnv.CLOUDFLARE_ACCOUNT_ID
    ?? Object.values(repo.workers).map((w) => w.toml.vars?.CF_ACCOUNT_ID).find(Boolean);
  const api = async (path) => {
    if (!token) throw new Error('CLOUDFLARE_API_TOKEN not set');
    if (!account) throw new Error('CLOUDFLARE_ACCOUNT_ID not set');
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, { headers: { authorization: `Bearer ${token}` } });
    const j = await r.json();
    if (!j.success) throw new Error(`${path}: ${JSON.stringify(j.errors).slice(0, 200)}`);
    return j.result;
  };
  try { live.scripts = (await api('/workers/scripts')).map((s) => s.id); } catch (e) { live.errors.scripts = msg(e); }

  const names = Object.keys(cfg.workers ?? {}).filter((n) => !worker || n === worker);
  for (const n of names) {
    const w = repo.workers[n]; if (!w) continue;
    const sn = scriptName(w, env);
    const sec = cfg.workers[n].secrets ?? {};
    if (!arr(sec.required).length && !arr(sec.any_of).length) continue;
    try { live.secrets[sn] = JSON.parse(wrangler(root, ['secret', 'list', '--name', sn, '--format', 'json'])).map((x) => x.name); } catch (e) { live.errors[`secrets:${sn}`] = msg(e); }
  }
  if (worker) return live;

  try {
    const domains = (await api('/workers/domains')).map((d) => ({ hostname: d.hostname, target: d.service }));
    const projects = [...new Set((cfg.domains?.[env] ?? []).filter((d) => d.kind === 'pages').map((d) => d.target))];
    for (const p of projects) {
      try { for (const d of await api(`/pages/projects/${p}/domains`)) domains.push({ hostname: d.name, target: p }); } catch (e) { live.errors.domains = msg(e); }
    }
    // zone routes (e.g. agentport route pattern) when a zone id is provided
    const zone = processEnv.CLOUDFLARE_ZONE_ID;
    if (zone && token) {
      const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}/workers/routes`, { headers: { authorization: `Bearer ${token}` } });
      const j = await r.json();
      if (j.success) live.routesChecked = true;
      if (j.success) for (const x of j.result) domains.push({ hostname: x.pattern.replace(/\/\*$/, ''), target: x.script });
    }
    live.domains = domains;
  } catch (e) { live.errors.domains = msg(e); }

  const ho = cfg.house_org;
  if (ho) {
    try {
      const sql = houseOrgSql(ho.product_slug);
      const out = wrangler(root, ['d1', 'execute', ho.db[env], '--remote', '--env', env, '--config', join('workers', ho.config_worker, 'wrangler.toml'), '--json', '--command', sql]);
      live.houseOrg = JSON.parse(out)[0]?.results ?? [];
    } catch (e) { live.errors.houseOrg = msg(e); }
  }
  return live;
}
