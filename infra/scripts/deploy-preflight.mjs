#!/usr/bin/env node
// Deploy preflight (NQA04, spec 6.3). Plain Node ESM, no dependencies.
//   node infra/scripts/deploy-preflight.mjs --env <staging|production> [--worker <name>] [--offline]
//        [--deploy] [--fixture <dir>] [--build-env <file.json>] [--json]
// Static checks always run. Live checks (secrets, deployments, custom domains, house org) run
// unless --offline; they are read-only. --fixture <dir> treats <dir> as the repo root and reads
// the live snapshot from <dir>/live.json instead of Cloudflare. --deploy marks a real deploy
// (enables the agents entrypoint guard, D-008). Exit 1 on any failure, 2 on usage errors.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRepo, staticChecks, liveChecks, render, ENVS } from './deploy-preflight/lib.mjs';
import { fetchLive } from './deploy-preflight/live-fetch.mjs';

const REAL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function parse(argv) {
  const o = { offline: false, deploy: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--offline') o.offline = true;
    else if (a === '--deploy') o.deploy = true;
    else if (a === '--json') o.json = true;
    else if (['--env', '--worker', '--fixture', '--build-env'].includes(a)) o[a.slice(2).replace(/-(\w)/, (_, c) => c.toUpperCase())] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

async function main() {
  let o;
  try { o = parse(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (!ENVS.includes(o.env)) { console.error('usage: deploy-preflight.mjs --env <staging|production> [--worker <name>] [--offline] [--deploy] [--fixture <dir>] [--build-env <file>] [--json]'); process.exit(2); }
  const root = o.fixture ? resolve(o.fixture) : REAL_ROOT;
  const repo = loadRepo(root);
  let buildEnv;
  if (o.buildEnv) buildEnv = JSON.parse(readFileSync(resolve(o.buildEnv), 'utf8'));
  else if (o.fixture && existsSync(join(root, 'frontend-env.json'))) buildEnv = JSON.parse(readFileSync(join(root, 'frontend-env.json'), 'utf8'))[o.env];
  const processEnv = o.fixture ? { NAELAO_DEPLOY_VIA: process.env.NAELAO_DEPLOY_VIA } : process.env;

  if (o.worker === 'agents' && o.deploy && processEnv.NAELAO_DEPLOY_VIA !== 'deploy-agents.sh') {
    console.error('REFUSED: agents must be deployed via infra/scripts/deploy-agents.sh (D-008, WORKFLOW_BUILD_ID pin).');
  }
  const rows = staticChecks(repo, o.env, { worker: o.worker, deploy: o.deploy, buildEnv, processEnv });
  if (!o.offline) {
    const live = o.fixture
      ? JSON.parse(readFileSync(join(root, 'live.json'), 'utf8'))[o.env] ?? {}
      : await fetchLive(repo, o.env, { worker: o.worker });
    rows.push(...liveChecks(repo, o.env, live, { worker: o.worker }));
  }
  if (o.json) console.log(JSON.stringify(rows, null, 2)); else console.log(`deploy preflight: env=${o.env}${o.worker ? ` worker=${o.worker}` : ''} mode=${o.offline ? 'offline' : 'live'}${o.fixture ? ' (fixture)' : ''}\n${render(rows)}`);
  process.exit(rows.some((r) => r.status === 'fail') ? 1 : 0);
}
main().catch((e) => { console.error(`preflight error: ${e.message}`); process.exit(2); });
