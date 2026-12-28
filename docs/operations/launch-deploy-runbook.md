# Launch deploy-readiness runbook (Workers Paid, custom domain)

Status: readiness document, written 2026-11-29 against checkout `08468602`; section 0.1 records the
engineering fixes made afterwards (local only). Sections 1-9 describe the pre-fix state unless 0.1 says otherwise.
Branch `ccr-f0eba57a-z1ovyr`. **Nothing in this document was executed against Cloudflare.** No
deploy, remote `wrangler` call, remote migration or secret write was made while writing it.

Evidence labels used throughout:

- **[REPO]** read from a checked-in file (path and line given where useful).
- **[LOCAL]** produced by a local-only command in this checkout (config rendering with
  `wrangler`'s `unstable_readConfig`, `wrangler deploy --dry-run`, the repo's own validators, an
  in-memory SQLite replay of the migrations). None of these contact Cloudflare.
- **[UNVERIFIED-LIVE]** a fact about the Cloudflare account, the live site or Cloudflare product
  limits that this repo cannot prove. Every such item needs a read-only check by the owner before
  it is relied on.

Related documents that already exist and are not repeated here:
[release-and-environment-safety.md](release-and-environment-safety.md),
[d1-release-migration-baseline.md](d1-release-migration-baseline.md),
[environment-isolation-inventory.md](environment-isolation-inventory.md),
[../DEPLOYMENT_SECRETS.md](../DEPLOYMENT_SECRETS.md) and [../DEPLOY_SECRETS.md](../DEPLOY_SECRETS.md)
(older; partly stale, see section 6), [../staging-smoke-test.md](../staging-smoke-test.md).

Authorization reminder from `AGENTS.md`: production deployment, rollout enablement, paid purchases,
destructive remote migrations and external messages each need separate owner authorization. This
runbook is a plan for that owner, not an authorization.

---

## 0. Go/no-go: blockers found in the checkout

The checked-in release pipeline **cannot deploy this code as it stands**. Each item below was
reproduced locally (validators) or read from source. Do not bypass the validators; fix the cause.

| # | Blocker | Evidence | Fix owner |
|---|---------|----------|-----------|
| B1 | Staging and production share one D1 database (`f29714eb-28bd-4c76-895d-eb186e92a88f`, 25 worker configs) and 11 KV namespaces. `validate_wrangler_env_isolation.py` fails, and both workflows run it in preflight. | [LOCAL] validator output; [REPO] `docs/operations/environment-isolation-inventory.md` | Owner: create a separate staging D1 + KV set, update every `[env.staging]` block |
| B2 | No D1 adoption baseline exists (`infra/release/baselines/` is absent). `release_migrations.py` refuses to touch D1 without one. | [LOCAL] `ls`; [REPO] `d1-release-migration-baseline.md` | Owner + DB owner |
| B3 | `infra/release/schema-manifest.json` stops at `0282_scheduled_job_service_grants` (282 entries). `infra/migrations/` holds 310 files; 0283-0310 (28 files) are absent from the manifest, and `deployment-manifest.json` `requiredSchemaVersion` is also 0282. `validate_release_manifest.py` reports 28 "migration is absent from manifest" errors. | [LOCAL] | Engineering: append sha256 entries, bump `requiredSchemaVersion`, add schema probes for new tables |
| B4 | `naelao-email` (`workers/email`) is in neither workflow's worker list nor the deployment manifest, so `validate_deployment_manifest.py` fails ("must include every Worker config exactly once") - yet `agents` and `agentport` bind it as a service. | [LOCAL]; [REPO] `deploy-prod.yml:166`, `deploy-staging.yml:201` | Engineering |
| B5 | `agents` declares service binding `VOICE_CALLS -> naelao-calls` in all three config blocks (`workers/agents/wrangler.toml:244-246, 715-717, 1012-1014`). No `workers/calls` exists in the repo and the repo docs call the owner "unresolved". Code treats the binding as optional (`workers/agents/src/env.ts:34`). If no such Worker exists, `wrangler deploy` of agents is expected to fail. | [REPO]; deploy failure [UNVERIFIED-LIVE] | Owner: confirm the Worker exists, or remove the binding for launch |
| B6 | `infra/environment/resource-receipts.json` is empty; the resource validator requires 158 fresh read-only receipts. | [REPO] `release-and-environment-safety.md` | Owner runs `collect_cloudflare_resource_receipts.py` (GET-only) |
| B7 | The `sandboxes` worker defines no `ENVIRONMENT` var (only `DATA_JURISDICTION`), but its `/health` returns `env: c.env.ENVIRONMENT` (`workers/sandboxes/src/index.ts:81`) and the router's `/health/dependencies` requires `health.env === ENVIRONMENT` for all eleven services (`workers/router/src/index.ts:249-282`). Expect `/health/dependencies` to return 503 (`failed: 1`) and the post-deploy probe (`probe_deployment_health.py`) to fail until `ENVIRONMENT` is set in sandboxes' `[env.*].vars`. | [REPO] + code reading (not executed against a deployment) | Engineering |
| B8 | `agents` builds one container image (`DynamicSandboxDO`, `Dockerfile.sandbox`: node, python, ffmpeg, poppler) plus any operator-pinned registry images; the Tool, Document and Media sandbox classes and Dockerfiles were removed on 2026-11-29. Wrangler needs Docker even for `--dry-run`: `wrangler deploy --dry-run --env=production --config=workers/agents/wrangler.toml` failed here with "The Docker CLI is needed to build the configured images". The Dockerfile copies `container/.vendor/node_modules`, which is gitignored (`.gitignore:29`) and produced only by `node scripts/stage-agent-container-deps.mjs` (run by `workers/agents` `pnpm build`). The deploy jobs install dependencies but do not run that script. | [LOCAL] + [REPO] | Engineering: add the staging step (and a Docker-capable runner) to the agents deploy |
| B9 | Triggers: staging deploys on push to `main`; production on tag `vMAJOR.MINOR.PATCH`. Neither fires from branch `Mcbt5s-Backup-2`. | [REPO] `deploy-staging.yml:6-9`, `deploy-prod.yml:9-12` | Owner decision on release path |
| B10 | The Product Shell (`apps/shell`, the app behind `naelao-shell.pages.dev`) is in no workflow, has no `wrangler.toml` and has no Pages project definition in the repo. | [REPO] | Engineering + owner |
| B11 | The router has no `routes`/custom-domain entry in `wrangler.toml`, and `workers_dev` is unset (so a `*.workers.dev` URL is enabled) for `router`, `agents`, `sandboxes`, `ws-gateway`. Only `agentport` declares routes. | [LOCAL] `unstable_readConfig` for both envs | Engineering + owner |
| B12 | Naming cutover: the live workers are the unsuffixed names (`naelao-router`, ... top-level config, `ENVIRONMENT="development"`). The workflows deploy `--env=production`, which creates **new** scripts named `naelao-*-production`. Durable Object storage belongs to a script name, so the new scripts start with empty DOs. | [REPO] config naming; live names [UNVERIFIED-LIVE] | Owner decision, section 5.4 |

If B1-B6 are not resolved the CI path is blocked by design; the manual path in this runbook still
must honour the same gates (separate databases, baseline, receipts).

### 0.1 Engineering resolution status (2026-11-29 repo pass; local only)

Target design assumed: a **fresh, separate production stack and a separate staging stack**, each with its
own D1 and KV; legacy unsuffixed live scripts and the top-level (dev/legacy) config blocks are untouched.
Nothing below was run against Cloudflare: no wrangler remote call, deploy, migration or secret write.
Commits are on `ccr-f0eba57a-z1ovyr`.

| # | Status | What changed / what remains |
|---|--------|-----------------------------|
| B1 | **FIXED in repo** (`2b785463`); resources **REMAIN** (owner) | Every `[env.staging]`/`[env.production]` D1 and KV id is now a distinct marker `REPLACE_WITH_{STAGING,PROD}_D1_ID` / `REPLACE_WITH_{STAGING,PROD}_KV_<BINDING>_ID` (12 per env; Wrangler cannot interpolate, so one marker per binding, filled in one command by `infra/scripts/apply_stack_ids.py`). `database_name` is `naelao-platform-{staging,production}`. `validate_wrangler_env_isolation.py` and `validate_rendered_environment_resources.mjs` now pass. `validate_environment_resources.py` stays **red by design** until the owner replaces the markers and records receipts (it rejects non-real-format ids). Note staging was also moved off the legacy shared D1/KV so a push to `main` can never run migrations against the live database. See 0.2. |
| B2 | **REMAINS** (tool FIXED, `1a99cec7`) | `release_migrations.py --emit-empty-baseline PATH --verified-by .. --evidence-ref ..` now writes the reviewed-format baseline for a brand-new **empty** D1 (read-only queries; refuses a non-empty database, refuses to overwrite). Documented in `d1-release-migration-baseline.md`. The baseline files themselves need the real database ids, so the owner generates, reviews and commits `infra/release/baselines/{staging,production}.json` (0.2). Adopting the existing live DB is not covered and stays a manual, reviewed process. |
| B3 | **FIXED** (`1a99cec7`) | `schema-manifest.json` has all 310 entries (sha256 computed from the files); `requiredSchemaVersion` and `deployment-manifest.json` are `0310_provider_event_dead_letters`. `validate_release_manifest.py` passes. Added runner probes (`POST_0282_SCHEMA_EXPECTATIONS`, 17 tables/columns from 0283-0310, unit tested) and 9 matching `LIMIT 0` consumer probes in both workflows (`5aae1568`; the deployment-manifest validator now requires them). |
| B4 | **FIXED** (`5aae1568`) | `naelao-email` deploys first in the production `WORKERS` list and as its own staging step before AgentPort, and is in the deployment manifest in both environments. `validate_deployment_manifest.py` passes; `worker-deployment-coverage` test passes. |
| B5 | **FIXED** (`5cff8047`) | `VOICE_CALLS -> naelao-calls` removed from `[env.staging]` and `[env.production]` (top-level legacy block kept). Code tolerates absence: `VOICE_CALLS?: Fetcher` (`workers/agents/src/env.ts:34`) and the `!this.env.VOICE_CALLS` guard in `outbound-reminder-workflow.ts:26` skip phone reminder calls. A comment in the toml shows how to re-add it once a `naelao-calls-<env>` Worker exists. Owner: decide later whether a calls Worker will be built. |
| B6 | **REMAINS** (owner) | Receipts are live evidence and cannot be produced offline. Run `collect_cloudflare_resource_receipts.py` (GET-only) after the resources exist (0.2). |
| B7 | **FIXED** (`2b785463`) | `ENVIRONMENT` added to sandboxes' top-level (`development`), staging and production vars, so `/health` reports the right env and the router dependency check can pass. Sandboxes tests pass (73). Not exercised against a deployment. |
| B8 | **FIXED in workflows**; **not runnable here** (`5aae1568`) | Both workflows now run `docker info` and `node scripts/stage-agent-container-deps.mjs` immediately before the agents deploy (GitHub `ubuntu-latest` has Docker). No Docker daemon exists in this environment, so the container build, `wrangler deploy --dry-run` for agents and the staging script's output were **not** executed here. Owner/CI must confirm the first agents deploy builds all four images. |
| B9 | **REMAINS** (owner decision) | Triggers unchanged: staging on push to `main`, production on tag `vX.Y.Z`; neither fires from `Mcbt5s-Backup-2`. Choose between merging to `main`, tagging, or adding a reviewed `workflow_dispatch`; adding one to the production workflow is a release-policy decision, so it was not made. |
| B10 | **FIXED in repo** (`5aae1568`); Pages projects **REMAIN** (owner) | Added `apps/shell/wrangler.toml` (Pages config, same shape as portal), a `deploy-shell-staging` job (`naelao-shell-staging`) and shell build + deploy in the production frontend job (`naelao-shell`); shell is in both manifests. New optional GitHub variables: `SHELL_URL_PROD/_STAGING` (default to the current hosts), `WS_GATEWAY_URL_PROD/_STAGING`. The Pages projects must be created and custom domains attached (0.2). next-on-pages build success was not verified here. |
| B11 | **PARTLY FIXED** (`bb53fea3`) | Router: commented `[[env.*.routes]]` custom-domain blocks (`api.naelao.com`, `api.staging.naelao.com`) added, left commented because the zone must be active and the health probe pins the host. `agents` and `sandboxes` now set `workers_dev = false` in both release envs (internal, service-binding only). **Remains**: owner uncomments the router route, adds `ws.<apex>` for ws-gateway, then sets `workers_dev = false` on router once the domain answers `/health`. |
| B12 | **RESOLVED by the fresh-stack design** (owner decision B12 option 1 taken) | Release configs deploy new `-production`/`-staging` scripts against new D1/KV; legacy unsuffixed scripts and the shared DB are not touched. DO state in legacy scripts does not transfer (intended: fresh stack). No data migration plan is needed unless the owner later wants legacy customer data in the new stack. |
| Domain | **FIXED in repo** (`bb53fea3`) | New vars `PLATFORM_APEX` (default `naelao.com`) and `PORTAL_APEX` (default `naelao.app`) consumed by router (`PRODUCT_SUBDOMAIN_APEX` still wins), spaces (reserved custom-hostname check), ws-gateway (default origin rule), agents (connector return-URL trust), portal-router (vanity subdomain), agentport (default issuer) and billing (dev checkout URL). Defaults equal today's values, so behaviour and tests are unchanged. `infra/scripts/set_platform_apex.py --apex X [--portal-apex Y]` rewrites the literal hostnames in worker TOMLs, the deployment manifest, workflow shell-URL defaults and `apps/*/wrangler.toml` and regenerates the resource map. Spaces `PRODUCT_SHELL_URL` is now `https://app.naelao.com` (production) / `https://staging-app.naelao.com` (staging) instead of `pages.dev`/empty. **Not rewritten**: SDK/CLI default base URLs (`packages/agentport-sdk`, `packages/agentport-cli`), app `NEXT_PUBLIC_*` fallbacks (already env-configurable), `mcp.naelao.com` connector endpoints, `llm.naelao.com`, support mailto, docs. |

Validator and test state after this pass (all local): `validate_release_manifest.py`,
`validate_deployment_manifest.py`, `validate_wrangler_env_isolation.py` and
`validate_rendered_environment_resources.mjs` pass; `validate_environment_resources.py` fails only on the
placeholder ids and missing receipts (expected until 0.2 is done). `tests/unit/wrangler-vars-parity.test.ts`
and `wrangler-binding-parity.test.ts` pass (the 8 pre-existing binding-parity failures were release-env
queue-name suffixes; the test now compares the queue stem and carries an explicit allow-list for the
removed `VOICE_CALLS`).

### 0.2 Exact owner commands remaining

Authorize each; none was run. Use a token that can create D1/KV/Pages in the target account.

```sh
# 1. Create resources (repeat with -staging names for staging)
npx wrangler d1 create naelao-platform-production            # note database_id (uuid)
for n in AGENT_CACHE CONFIG KB_CACHE METRICS_CACHE NAELAO_CONFIG_KV NONCE_STORE PORTAL_KV \
         QUOTA_CACHE SEMANTIC_CACHE_KV SESSION_REVOCATION SPACES_KV; do
  npx wrangler kv namespace create "naelao-$(echo $n | tr 'A-Z_' 'a-z-')-production"   # note id
done
# queues, R2 buckets, Vectorize indexes, as listed in section 1.3 (names unchanged)

# 2. Put the ids in one file and fill the TOMLs (local edit + regenerates the resource map)
python3 infra/scripts/apply_stack_ids.py --environment production --template > production-ids.json   # edit values
python3 infra/scripts/apply_stack_ids.py --environment production --ids production-ids.json
python3 infra/scripts/apply_stack_ids.py --environment production --list    # must report 0 remaining

# 3. Baselines for the new empty databases (read-only; review the JSON, then commit)
python3 infra/scripts/release_migrations.py --environment production --database-id "$D1_PROD_ID" \
  --emit-empty-baseline infra/release/baselines/production.json --verified-by "<you>" --evidence-ref "<change record>"

# 4. Read-only receipts, then the full resource preflight
python3 infra/scripts/collect_cloudflare_resource_receipts.py --observer "<you>" --output infra/environment/resource-receipts.json
python3 infra/scripts/validate_environment_resources.py

# 5. Pages projects (shell and dashboard shown; staging twins end in -staging) and custom domains
npx wrangler pages project create naelao-shell --production-branch=main
npx wrangler pages project create naelao-dashboard --production-branch=main

# 6. Agents containers (Docker needed; CI does steps a-b automatically)
docker info && node scripts/stage-agent-container-deps.mjs
npx wrangler deploy --dry-run --env=production --config=workers/agents/wrangler.toml
```

Also owner-only: set GitHub environment variables `D1_DATABASE_ID_STAGING/_PROD`, `API_URL_*`,
`DASHBOARD_URL_*` (+ optional `SHELL_URL_*`, `WS_GATEWAY_URL_*`); `wrangler secret put` per section 6;
uncomment the router route after the zone is active; decide B9; then continue with sections 3 and 8.

---

## 1. Inventory

Build/deploy tooling [REPO]: Node `>=22.5.0` (`package.json` engines; workflows use `22`), pnpm
`9.12.0` (`packageManager`), `wrangler ^4.149.0`, `pnpm install --frozen-lockfile`, then
`pnpm turbo run build` (builds packages; also `pnpm --filter @naelao/agents build`).

Every Worker config has top level + `[env.staging]` + `[env.production]`; `vars`, bindings and
services do **not** inherit across envs (see the "vars-replacement trap" comments in each toml), so
always pass `--env=production` or `--env=staging`. Deploying without `--env` ships the
`ENVIRONMENT="development"` / localhost-CORS block (workflow comment F-13).

Worker deploy command (all workers) [REPO `deploy-prod.yml:157-195`]:

```sh
npx wrangler deploy --env=production --config=workers/<name>/wrangler.toml
# agents only, optional inbound-email domain:
npx wrangler deploy --var "EMAIL_INGRESS_DOMAIN:<domain>" --env=production --config=workers/agents/wrangler.toml
```

Production script name is `naelao-<name>-production` except AgentPort (`agentport-api-production`).
Staging is `-staging`. [LOCAL] `unstable_readConfig` confirmed these names.

Tier legend: **L1** = in the transitive service-binding closure of
router/auth/agents/spaces/billing (must exist for those to deploy and for
`/health/dependencies` to pass); **L2** = needed by a core user flow through a queue/event even
though nothing binds to it; **D** = deferrable.

### 1.1 Workers

| Worker (dir) | Tier | Prod script | D1 | KV | R2 | DO classes (own) | Queues | Service bindings (production target) | Other | Crons |
|---|---|---|---|---|---|---|---|---|---|---|
| router | L1 | naelao-router-production | PLATFORM_DB | SESSION_REVOCATION, CONFIG, NONCE_STORE, QUOTA_CACHE | - | RateLimitDO | - | spaces, knowledge, eval, agents, auth, credentials, analytics, billing, marketplace, portal-router, sandboxes | AI | - |
| auth | L1 | naelao-auth-production | PLATFORM_DB | - | - | - | - | notifications, agentport-api | - | `*/5` |
| agents | L1 | naelao-agents-production | PLATFORM_DB | AGENT_CACHE | SCRIPTS_R2 | NaelaoAgentDO, OwnerVoiceAgent, HITLApprovalDO, TaskDO, DynamicSandboxDO, LocalTunnelDO, RiskGuardDO, ConcurrencyDO, WorkspaceCoordinatorDO, LiveRuntimeControlDO, WorkflowRunDO | prod: naelao-agent-ticks, naelao-channel-sessions (P+C) | knowledge, spaces, billing, mcp-hub, credentials, browser, naelao-calls (unresolved), self (x2), agentport-api, naelao-email, sandboxes, notifications, artifact, ws-gateway | AI, 2 Vectorize, Analytics Engine, `send_email`, 4 containers, 5 Workflows | `0 * * * *`, `*/5` |
| spaces | L1 | naelao-spaces-production | PLATFORM_DB | NAELAO_CONFIG_KV | EXPORTS_BUCKET, SCRIPTS_R2, KB_BUCKET | SpaceDO, LockDO, FeatureFlagDO, TransactionCoordinatorDO, SpaceTypeRegistryDO, BuilderAccountDO, ProductUserDO, MicroAppDO, ConformanceSandboxDO | producers: naelao-provisioning-queue, naelao-events-production | billing, agents, ws-gateway, notifications, knowledge, browser, self | Analytics Engine, 1 Workflow | `*/5` |
| billing | L1 | naelao-billing-production | PLATFORM_DB | QUOTA_CACHE | - | - | naelao-billing-events (P+C), naelao-events-production (P) | agents, spaces | - | `0 0 * * *`, `*/5`, `15 * * * *` |
| knowledge | L1 | naelao-knowledge-production | PLATFORM_DB | KB_CACHE, SEMANTIC_CACHE_KV | KB_BUCKET | - | naelao-events-production (P) | billing | AI, Vectorize naelao-kb-vectors + naelao-semantic-cache, Analytics Engine | `*/5` |
| eval | L1 | naelao-eval-production | PLATFORM_DB | - | - | - | - | agents | - | - |
| credentials | L1 | naelao-credentials-production | PLATFORM_DB | - | - | - | - | spaces | Analytics Engine | - |
| analytics | L1 | naelao-analytics-production | PLATFORM_DB | METRICS_CACHE | - | - | naelao-analytics (C) | - | Analytics Engine | - |
| marketplace | L1 | naelao-marketplace-production | PLATFORM_DB | - | - | - | - | billing | Vectorize naelao-space-types | - |
| portal-router | L1 | naelao-portal-router-production | PLATFORM_DB | - | - | - | - | - | - | - |
| sandboxes | L1 | naelao-sandboxes-production | PLATFORM_DB | - | - | - | - | agents, agentport-api | Analytics Engine | `*/5` |
| agentport | L1 | agentport-api-production | PLATFORM_DB | - | - | - | - | naelao-email | route `agentport.naelao.com/*` | `* * * * *` |
| email | L1 | naelao-email-production | PLATFORM_DB | - | NEMAIL_R2 (naelao-email-raw-production) | - | - | - | `send_email` | `*/1` |
| notifications | L1 | naelao-notifications-production | PLATFORM_DB | - | - | - | naelao-notifications-queue-production, naelao-notifications-dlq-production (C) | credentials, spaces | - | - |
| mcp-hub | L1 | naelao-mcp-hub-production | PLATFORM_DB | - | - | - | - | credentials, agents, billing, agentport-api | - | - |
| artifact | L1 | naelao-artifact-production | - | - | ARTIFACT_BUCKET, REPOSITORY_OBJECTS, WORKSPACE_R2 | RepositoryDO (own); WorkspaceCoordinatorDO + ConcurrencyDO **from naelao-agents-production** | - | - | - | - |
| browser | L1 | naelao-browser-production | PLATFORM_DB | - | BROWSER_ARTIFACTS | BrowserSessionDO, WebsiteProfileDO | - | spaces | Browser Rendering | - |
| ws-gateway | L1 | naelao-ws-gateway-production | - | - | - | WsHubDO | - | - | public WebSocket (`/ws`) | - |
| provisioner | L2 | naelao-provisioner-production | PLATFORM_DB | SPACES_KV, PORTAL_KV | SCRIPTS_R2 | - | naelao-provisioning-queue (C) | spaces, agents | - | - |
| workflows | L2 | naelao-workflows-production | PLATFORM_DB | QUOTA_CACHE | KB_BUCKET, ARTIFACT_R2_BUCKET, REPOSITORY_OBJECTS, SCRIPTS_R2 | - | naelao-events-production (P+C), notifications-queue (P), naelao-analytics (P) | spaces, knowledge, agents | Vectorize naelao-kb-prod; 5 Workflows (SpaceProvisioning, DataErasure, KbIngestion, Dunning, QueueHealth) | `*/30` |
| admin | D | naelao-admin-production | PLATFORM_DB | - | - | - | naelao-dlq (C) | - | Analytics Engine | - |
| assistant | D | naelao-assistant-production | PLATFORM_DB | - | - | - | - | - | Vectorize naelao-platform-docs; `LLM_GATEWAY_URL=https://llm.naelao.com` | - |
| threads | D | naelao-threads-production | PLATFORM_DB | - | - | - | naelao-channel-sessions (P) | - | `LLM_GATEWAY_URL` | - |
| connector-gumroad / connector-whop | D | naelao-connector-*-production | - | - | - | - | - | - | - | - |
| security-gateway | D | naelao-security-gateway-production | PLATFORM_DB | - | - | RateLimiterDO | - | - | - | - |
| sweeper | D | naelao-sweeper-production | PLATFORM_DB | - | KB_BUCKET, SCRIPTS_R2 | - | - | - | Vectorize naelao-kb-vectors | `0 3 * * *` |
| synthetics | D | naelao-synthetics-production | PLATFORM_DB | - | - | - | - | - | `PLATFORM_API_URL` | `* * * * *` |

Sources: `workers/*/wrangler.toml` plus [LOCAL] rendered config per env. Config files:
`workers/<name>/wrangler.toml` (29 files). Not deployed: `workers/agents/workspace-runtime-smoke/wrangler.toml`
(a smoke harness with its own DO classes and R2 bucket `workspace-coordinator-runtime-smoke`),
`workers/browser/wrangler.local.toml` (local), `workers/modal-host` (Modal/Docker, no wrangler).
`packages/llm-gateway` is a library; nothing in the repo deploys a Worker for `llm.naelao.com`.

### 1.2 Pages apps and static assets

| App | Config | Build | Deploy (CI) | Project name (prod / staging) | Launch tier |
|---|---|---|---|---|---|
| shell (`apps/shell`, product end-user UI; `/api/naelao/[...path]` edge proxy) | none | `pnpm --filter @naelao/shell exec next-on-pages` (dependency present; not run here) | **none** (B10) | live: `naelao-shell.pages.dev` | **Launch (needed)** |
| dashboard (`apps/dashboard`, builder UI) | none | `... @naelao/dashboard exec next-on-pages` | `deploy-prod.yml:233-243` | `naelao-dashboard` / `naelao-dashboard-staging` | Launch (builder flows) |
| portal (`apps/portal`) | `apps/portal/wrangler.toml` (`pages_build_output_dir=.vercel/output/static`) | next-on-pages | same step | `naelao-portal` / `-staging` | Deferrable |
| marketplace-web | none | next-on-pages | same step | `naelao-marketplace` / `-staging` | Deferrable |
| widget (`apps/widget`) | - | `pnpm --filter @naelao/widget build` (esbuild) | `wrangler r2 object put naelao-static/widget/...` | R2 bucket `naelao-static` (not bound to any Worker; must exist) | Deferrable |
| launchpad (`apps/launchpad`) | static `src/index.html`, no package.json | - | none | - | Not deployable as-is |
| ui-sdk-poc | vite POC | - | none | - | Not a deployable |

Pages deploy command [REPO]: `npx wrangler pages deploy apps/<app>/.vercel/output/static --project-name=<project> --branch=main` (token `CF_PAGES_TOKEN`).
Whether the next-on-pages builds succeed (edge-runtime coverage of dynamic routes) was **not
verified** here. Frontend build-time variables (baked into the bundle; a missing
`NEXT_PUBLIC_API_URL` silently falls back to `http://localhost:8787`, e.g.
`apps/shell/src/lib/api.ts:11`): `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_DASHBOARD_URL`,
`NEXT_PUBLIC_PRODUCT_SHELL_URL`, `NEXT_PUBLIC_SHELL_URL` (dashboard, `apps/dashboard/src/lib/product-url.ts:14`; **unset by both
workflows**, so product links default to `https://naelao-shell.pages.dev`, line 9),
`NEXT_PUBLIC_WS_GATEWAY_URL` (shell, `CanvasContainer.tsx:126`), and the shell runtime variable
`NAELAO_API_URL` (read by the edge proxy, `apps/shell/src/app/api/naelao/[...path]/route.ts:6`).

### 1.3 Shared resources to exist before any Worker deploys

Names rendered from `[env.production]` / `[env.staging]` [LOCAL]. Queues, R2 buckets, KV
namespaces, Vectorize indexes and the D1 database must exist (Wrangler does not create them on
`deploy`); Analytics Engine datasets and Workflows are created on first write/deploy. All
existence is [UNVERIFIED-LIVE]; `infra/terraform` uses different names and is not authoritative.

- **D1**: `naelao-platform` / `f29714eb-...` (production and, today, staging - B1). Need a distinct staging DB.
- **KV (production IDs, also reused by staging today)**: QUOTA_CACHE `0b8cfd9b...`, SPACES_KV `0fdaabda...`, SEMANTIC_CACHE_KV `10ca4eca...`, NAELAO_CONFIG_KV `2816ec20...`, SESSION_REVOCATION `3f2a9f17...`, PORTAL_KV `50fe6d17...`, METRICS_CACHE `6e38f2bd...`, AGENT_CACHE `8564eeac...`, CONFIG `8af2d30b...`, KB_CACHE `bd6fe7b9...`, NONCE_STORE `d9668899...`.
- **R2 (production)**: `naelao-agent-scripts`, `naelao-artifacts`, `naelao-browser-artifacts`, `naelao-email-raw-production`, `naelao-exports`, `naelao-kb`, `naelao-repository-objects`; plus `naelao-static` for the widget. Staging uses `-staging` suffixes (`naelao-email-raw-staging`, ...).
- **Queues (production)**: `naelao-agent-ticks`, `naelao-analytics`, `naelao-billing-events`, `naelao-channel-sessions`, `naelao-dlq`, `naelao-events-production`, `naelao-notifications-dlq-production`, `naelao-notifications-queue-production`, `naelao-provisioning-queue`. Staging: same stems with `-staging`.
- **Vectorize (production)**: `naelao-agent-memory`, `naelao-agent-scripts`, `naelao-kb-prod`, `naelao-kb-vectors`, `naelao-platform-docs`, `naelao-semantic-cache`, `naelao-space-types`. Dimensions/metric are not recorded in current docs (only a stale note of 768/cosine for an old index name) - take them from the embedding model code before creating. Note `workflows` ingests into `naelao-kb-prod` while `knowledge` reads `naelao-kb-vectors`; confirm these are meant to be different indexes.
- **Workflows (production names)**: AgentTaskWorkflow, BlueprintConformanceWorkflow, CompanyAutomationWorkflow, DataErasureWorkflow, DunningWorkflow, GenericSubagentWorkflow, KbIngestionWorkflow, QueueHealthWorkflow, ScheduledReminderWorkflow, ScriptRunWorkflow, SpaceProvisioningWorkflow (`-staging` suffix in staging).
- **Analytics Engine**: `naelao_agent_events`, `naelao_analytics`, `naelao_events`, `naelao_knowledge_retrieval`.

---

## 2. Minimal launch set vs deferrable

Computed from the production `[[services]]`, DO `script_name` and queue wiring [REPO + LOCAL].

**Minimal launch (21 Workers)**: `router`, `auth`, `agents`, `spaces`, `billing` (the five you named) and
what they bind to or need to function:

- bound by router: `knowledge`, `eval`, `credentials`, `analytics`, `marketplace`, `portal-router`, `sandboxes`
- bound by agents/spaces/auth/billing: `agentport`, `email`, `notifications`, `mcp-hub`, `artifact`, `browser`, `ws-gateway`
- queue/event consumers on the core path: `provisioner` (Spaces enqueues provisioning in any non-development env: `workers/spaces/src/create-space.ts:290,393`, so creating a space does not complete without it) and `workflows` (consumes `naelao-events-production`: erasure, KB ingestion, dunning, queue health; Spaces' erasure endpoint returns `erasure_unavailable` without the queue, `workers/spaces/src/index.ts:213`)

`router`'s `/health/dependencies` checks all eleven of its bindings, and `probe_deployment_health.py`
requires that check, so the router-bound eleven are required even for a "minimal" health-green launch.

**Frontends for minimal launch**: Pages `shell` (end users) and `dashboard` (builder sign-up/product creation).

**Deferrable (8 Workers; none are bound to by the launch set)**: `admin`, `assistant`, `threads`
(both depend on `https://llm.naelao.com`, which nothing in the repo deploys), `connector-gumroad`,
`connector-whop`, `security-gateway`, `sweeper`, `synthetics`. Caveats: `sweeper` (daily purge at
03:00) and `synthetics` (every minute) have crons that act on the database as soon as they are
deployed; deploy them deliberately after launch rather than as a side effect of "deploy all".
Synthetics is the existing monitor of `/health` + `/health/dependencies` and should follow launch
quickly. **Deferrable Pages**: `portal`, `marketplace-web`, widget. (The router CORS list and
`MARKETPLACE_WEB_URL` still name them.)

Note: the repo's workflows and manifests deploy all 28 listed Workers (B4 adds email as 29th).
A trimmed deploy is a manual operator action and a deliberate deviation from
`infra/release/deployment-manifest.json`; record it in the release record.

---

## 3. Dependency order

Rules found in the configs [REPO]:

1. Queues, R2, KV, Vectorize, D1 exist first (section 1.3). Queue consumers fail to deploy if the queue is missing.
2. A Durable Object binding with `script_name` needs the owning script deployed: `artifact` uses
   `WorkspaceCoordinatorDO` and `ConcurrencyDO` from `naelao-agents-<env>`
   (`workers/artifact/wrangler.toml`); `security-gateway` references itself.
   **agents must precede artifact.**
3. Service bindings name a target script. Cloudflare is expected to reject a binding to a script
   that does not exist [UNVERIFIED-LIVE; confirm with the first staging deploy].
4. The binding graph has **cycles**: agents <-> spaces, billing <-> agents/spaces,
   spaces -> notifications -> credentials -> spaces, agents <-> sandboxes. No topological order
   exists. If rule 3 holds, bootstrap each missing `<name>-staging`/`-production` script once with
   a trivial placeholder Worker (no DO migrations, no bindings), then deploy real code in the order
   below; the real deploy replaces the placeholder. The checked-in workflows imply order is
   not enforced: production deploys alphabetically (`admin agentport agents ... router ...`) and
   staging deploys router first (`deploy-staging.yml:153`). Both were last proven green against the
   **old** worker set; whether they work on a fresh account is untested.

Recommended order (first deploy of the `-staging` then `-production` script set):

| Step | Workers | Why |
|---|---|---|
| 0 | Resources (1.3), D1 migrations (section 5), secrets (section 6) | Bindings and `validateEnv` need them |
| 1 | `email`, `ws-gateway`, `analytics`, `portal-router` | No outbound service bindings |
| 2 | `agentport` | Binds only `naelao-email`; owns the one declared route |
| 3 | `agents` | Owner of 14 DO classes + 5 Workflows + containers; artifact depends on its DOs |
| 4 | `artifact`, `spaces` | artifact needs agents' DOs; spaces owns 9 DO classes |
| 5 | `billing`, `credentials`, `notifications`, `knowledge`, `browser`, `mcp-hub`, `sandboxes`, `eval`, `marketplace`, `auth` | All bind into steps 1-4 (cycles resolved by placeholders) |
| 6 | `provisioner`, `workflows` | Queue consumers; deploy once spaces/agents exist |
| 7 | `router` | Public entry; binds eleven services; deploy last so its `/health/dependencies` is meaningful |
| 8 | Pages: `shell`, `dashboard` | Only after the worker probe is green (workflow does the same: frontends `needs: deploy-workers`) |
| 9 | Deferrables (`synthetics`, `sweeper`, `admin`, ...) | Optional |

### 3.1 Durable Object migration tags

Tags are applied by Wrangler in file order per script; tags are append-only (never edit, reorder or
reuse). A **new** script (every `-production`/`-staging` name is new, B12) runs the whole list in
sequence on first deploy. An **existing** script's last-applied tag is [UNVERIFIED-LIVE]; check it
(read-only) before the first deploy of that script, and treat any mismatch as a stop.
Rendered migration counts match the TOML in both envs [LOCAL].

| Worker | Tags (in order) |
|---|---|
| agents | v1 NaelaoAgentDO; v2 HITLApprovalDO; v3 TaskDO; v4 ProductDO, BusinessDO; v5 ToolSandboxDO; v6 ConcurrencyDO; v7 LocalTunnelDO; **v8 deletes ProductDO, BusinessDO**; v9 RiskGuardDO; v10 WorkflowRunDO; v11-containers DocumentSandboxDO, MediaSandboxDO; v12-owner-voice-agent OwnerVoiceAgent; v13-customer-voice-agent CustomerVoiceAgent; v14-dynamic-sandbox DynamicSandboxDO; **v15-retire-customer-voice-agent deletes CustomerVoiceAgent**; v16-workspace-coordinator WorkspaceCoordinatorDO; v17-live-runtime-control LiveRuntimeControlDO (all `new_sqlite_classes`); **v18-retire-tool-document-media-sandboxes deletes ToolSandboxDO, DocumentSandboxDO, MediaSandboxDO** (inherited by staging and production; owner confirmed no live runtimes in them) |
| spaces | v1 SpaceDO; v2 LockDO; v3 FeatureFlagDO; v4 TransactionCoordinatorDO; v5 SpaceTypeRegistryDO; v6 BuilderAccountDO; v7 ProductUserDO; v8 MicroAppDO; v9 ConformanceSandboxDO |
| browser | v1-browser-sessions BrowserSessionDO; v2-website-profiles WebsiteProfileDO |
| artifact | v1 RepositoryDO (its WorkspaceCoordinatorDO/ConcurrencyDO bindings reference agents' migrations) |
| router | v1 RateLimitDO |
| ws-gateway | v1 WsHubDO |
| security-gateway (D) | v1 RateLimiterDO |

Cautions: the v8/v15 deletions destroy stored state of those classes on any script that still has
them (only relevant if re-using an existing script); a Durable Object migration cannot be
reversed by `wrangler rollback` (section 7; [UNVERIFIED-LIVE]); adding a DO class later needs a
new tag in the same deploy; the three container-backed sandbox classes also need the container
image to build (B8).

---

## 4. Flags: code deploy is inert until flags flip

All new rollout flags are string vars defaulting to `"false"` in every `[env.production]` block
[REPO; checked by reading `[env.production].vars` of every worker]:

- agents: `MANAGED_OFFERINGS_ENABLED`, `MANAGED_SUBSCRIPTIONS_ENABLED`, `MANAGED_RECONCILIATION_ENABLED`, `MANAGED_LIMITS_COMPOSED_ENABLED`, `MANAGED_RESOURCES_PANEL_ENABLED`, `MANAGED_EXECUTION_PIPELINE_ENABLED`, `PROVIDER_EVENT_MODULE_ENABLED`, `AGENTMAIL_SEND_BILLING_ENABLED`, `TELNYX_MANAGED_ENABLED`, `TELNYX_EXTENSION_STREAMING_ENABLED/_ACCEPTED`, `WORKER_PREFERENCES_ENABLED`, `WORKER_BRANCH_RETENTION_ENABLED`, `RUN_LOG_RETENTION_ENABLED`, `GOAL_CREDIT_CEILING_ENABLED`, `EXTENSION_RESOURCE_PRICING_ENABLED`, `KNOWLEDGE_RESPONSE_CACHE_ENABLED`, `DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED`, `DYNAMIC_PRIVATE_STATE_BACKUP_ENABLED`, `UNIFIED_WORKSPACE_ENABLED`, `WORKSPACE_DUAL_READ_ENABLED`, `LIVE_WORKSPACE_ENABLED`, `HIGGSFIELD_BYO_ENABLED`
- spaces: `UNIFIED_WORKSPACE_ENABLED`, `WORKSPACE_DUAL_READ_ENABLED`, `PROJECT_MEMORY_RETENTION_ENABLED`, `SUBSPACE_RESOURCE_LINKS_ENABLED`, `TEMPLATE_RESOURCE_REQUIREMENTS_ENABLED`, `TEMPLATE_RUNTIME_PROFILE_ENABLED`
- billing: `MANAGED_OFFERINGS_ENABLED`, `MANAGED_LIMITS_COMPOSED_ENABLED`, `ALLOW_DEV_CHECKOUTS`
- artifact: `UNIFIED_WORKSPACE_ENABLED`, `WORKSPACE_DUAL_READ_ENABLED`
- knowledge: `KNOWLEDGE_RESPONSE_CACHE_ENABLED`, `KNOWLEDGE_WEBSITE_REFRESH_SCHEDULE_ENABLED`, `KNOWLEDGE_WEBSITE_CRAWL_ENABLED`, `KNOWLEDGE_IMAGE_PARSE_ENABLED`
- email: `NAELAO_EMAIL_ENABLED`, `NAELAO_EMAIL_DOMAINS=""`, `NAELAO_EMAIL_BOUNCE_ADDRESS=""`; agentport: `EMAIL_PROVISIONING_ENABLED`, `AGENTPORT_ORG_LINK_ENABLED`
- **Not off by default**: agents `DYNAMIC_PYTHON_ENABLED = "true"` (production block). Review it before launch.

What "inert" does and does not mean:

- Flag-gated routes are written to return a not-found shape when off (comments in `workers/agents/wrangler.toml` ~385-389), and email dispatch is a no-op while `NAELAO_EMAIL_ENABLED` is false (`workers/email/wrangler.toml`). Per-route behavior was not exercised here.
- **Cron triggers run regardless of flags** the moment a Worker deploys (14 production cron triggers: agentport 1/min, email 1/min, synthetics 1/min, agents 2, billing 3, auth, knowledge, sandboxes, spaces, workflows, sweeper). They query the database, so **migrations (section 5) must be applied before code**, including 0283-0310.
- Enabling any flag is a separate step after smoke checks, one flag at a time in staging first (`AGENTS.md`; `docs/operations/managed-services-acceptance.md`). Flag changes are Wrangler var edits plus redeploy.

---

## 5. D1 migrations

### 5.1 How they are applied

Only path in CI: `python3 infra/scripts/release_migrations.py --environment <env> --database-id <id> --execution-id <id> --baseline infra/release/baselines/<env>.json --wrangler npx wrangler`
(`deploy-prod.yml:108-125`, `deploy-staging.yml:104`). It applies `infra/migrations/*.sql` in
lexical order with a durable ledger (`naelao_release_migrations`), per-file sha256 checksum
receipts, a single-writer lock (`naelao_release_migration_lock`, never auto-released), then runs
zero-row consumer probes (`SELECT ... LIMIT 0`) before Workers deploy. A failed file leaves no
receipt and retains the lock; resume only with the recorded owner via `D1_MIGRATION_RESUME_OWNER`.
Each Worker also carries `migrations_dir = "../../infra/migrations"` on its D1 binding, so
`wrangler d1 migrations apply` would work mechanically, but the docs make the runner the only
sanctioned path; do not mix them (they use different ledgers).

Read-only baseline inspection (owner, per database, with a read-only token):

```sh
python3 infra/scripts/release_migrations.py --environment staging --database-id "$D1_STAGING_ID" --inspect-baseline
```

**Safe order (production)**

1. Take a recovery point first: `wrangler d1 time-travel info <db>` (read-only, record the bookmark) and a `wrangler d1 export` to a private file. D1 export limitations (e.g. virtual tables) and Time Travel retention for the plan are [UNVERIFIED-LIVE].
2. Create baselines (section 5.3). Fix B3 so the manifest covers 0283-0310 and bump `requiredSchemaVersion`.
3. Run the runner against **staging** first (a separate DB, ideally restored from a copy of production data), then probes, then smoke (section 6.2).
4. Run against production only after staging is green and the owner authorizes the destructive set (5.4). Then deploy Workers (section 3).
5. Expand/contract: never rely on reversing a migration (`release-and-environment-safety.md`).

### 5.2 Full list and replay evidence

310 files `0001` ... `0310` (full list in the appendix). Anomalies [LOCAL]: two files share prefix
`0092` (`0092_marketplace_template_subscriptions.sql`, `0092_mcp_connector_provider_pin.sql`, both in the manifest,
sorted lexically) and number `0190` is absent (`0189` -> `0191`). A replay of all 310 files in
lexical order into an empty in-memory SQLite 3.53.1 completed with 0 errors and 347 tables. This
is not D1 itself (D1's SQLite build, statement limits and transaction semantics were not tested),
so a staging run on a real empty D1 is still required. The 14 migrations
`0294-0301, 0303, 0305, 0307-0310` carry the comment "Not applied remotely by the task that added it".
`0283-0310` are the MS-27..MS-50 slice and are expected to be missing from the live database
[UNVERIFIED-LIVE]; the live database's actual level is also unknown.

### 5.3 Baselines

Per `d1-release-migration-baseline.md`: an **empty** staging DB uses an empty `migrations` list,
`nativeMigrationNames: []`, `attestedSchemaVersion: null` after its empty fingerprint is reviewed.
The existing live DB needs a reviewed baseline that accounts for every migration through its true
version, with the single allowed skip (`0164` only if legacy `agentport_messages` is absent).
Never derive a baseline from source history alone. A baseline is environment-specific; do not copy.

### 5.4 Destructive and data-changing migrations (old database risk)

| Migration | Effect on an existing database |
|---|---|
| 0073_project_scoped_automation | `DELETE`s root-level `scheduled_jobs` (and their runs) with no `project_id`, and `DELETE FROM triggers`, then rebuilds the tables |
| 0151_retire_business_commerce | Copies verified custom domains into `space_domains`, then **drops 15 tables** (`business_services`, `business_memberships`, `business_invites`, `launchpad_products`, `launchpad_orders`, `business_subscriptions`, `reseller_ledger`, `reseller_accounts`, `tenant_hierarchy`, `payment_connections`, `payout_destinations`, `wallet_transactions`, `whop_payout_requests`, `whop_sub_merchants`, `payout_requests`) |
| 0164 / 0166 | 0164 redacts legacy `agentport_messages` bodies; 0166 drops that table |
| 0052, 0062, 0064, 0065, 0067, 0077, 0235, 0236, 0269, 0283, 0297, 0307 | Table rebuilds (copy, drop, rename), several change CHECK constraints; 0307 rebuilds `agentport_action_receipts` |

Consequences: (a) if the live site's old code still reads dropped tables (e.g. `business_services`),
applying these to the **shared live DB** breaks the live site immediately and irreversibly (B1/B12);
(b) data in dropped tables is lost - export first; (c) rebuilds on large tables hold D1 write
locks. Pre-check with the read-only row counts of `business_services`, `launchpad_orders`,
`wallet_transactions`, `reseller_ledger`, `triggers`, `scheduled_jobs` before authorizing.

### 5.5 Schema probes and the deployment manifest

CI runs 32 probe statements (`deploy-prod.yml:126-155`), none of them for 0283-0310 objects
(e.g. `provider_event_dead_letters`, `agentport_action_receipts` `uncertain` outcome). Add probes
when B3 is fixed. The unit tests for the runner and manifests run in preflight
(`test_release_migrations.py`, `test_validate_release_manifest.py`, ...).

---

## 6. Secrets and variables (names only; no values anywhere in this document)

Extracted from each worker's `Env` interface, `validateEnv()` and the wrangler comments, minus names
already declared as vars/bindings in the toml [REPO, scripted extraction + manual read]. Whether any
secret is already set on the account is [UNVERIFIED-LIVE]. Set per worker **and per environment**:
`npx wrangler secret put NAME --env production --config workers/<name>/wrangler.toml`.
`PLATFORM_SECRET` must be the **same value on every worker** (signs the internal HMAC token);
`JWT_SECRET` must be the same on `router` and `auth`.

| Worker | Hard-required (worker errors or refuses without) | Needed for a feature at launch | Optional / degrades |
|---|---|---|---|
| router | `JWT_SECRET`, `PLATFORM_SECRET` (`validateEnv`, `workers/router/src/index.ts:125-130`; runs before **every** route including `/health`) | - | `PRODUCT_SUBDOMAIN_APEX` (var, defaults `naelao.com`) |
| auth | `JWT_SECRET`, `PLATFORM_SECRET` | - | - |
| agents | `PLATFORM_SECRET` (`validateEnv`, `workers/agents/src/index.ts:1107`) | LLM path: `NAELAO_AIG_TOKEN` (gateway; vars `NAELAO_ACCOUNT_ID`, `NAELAO_GATEWAY_ID` are in toml) **or** `ANTHROPIC_API_KEY`; without both, LLM calls fail honestly | `CF_API_TOKEN`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `GOOGLE_AI_STUDIO_API_KEY`, `COMPOSIO_API_KEY`, `PIPEDREAM_CLIENT_ID/_SECRET/_PROJECT_ID`, `AGENTMAIL_API_KEY`, channel secrets (`SLACK_*`, `DISCORD_*`, `TELEGRAM_*`, `TWILIO_*`, `WHATSAPP_*`), `TELNYX_MANAGED_*`, `SCALEDOWN_API_KEY`, `MANAGED_SERVICES_OPERATOR_SECRET`, `LIVE_RUNTIME_OPERATOR_SECRET`, `DYNAMIC_PRIVATE_STATE_BACKUP_KEY`; var `PUBLIC_AGENTS_URL` (OAuth redirect; unset today, `index.ts:503`) |
| spaces | `PLATFORM_SECRET` | `NAELAO_DASHBOARD_TENANT_ID` (toml comment: set before granting dashboard access; also Launchpad bootstrap tenant) | `CF_API_TOKEN` + `CF_SAAS_ZONE_ID` (custom hostnames; absent => `pending_dns`), `ACTION_RECEIPT_HMAC_KEY` (+`_KEY_VERSION`, `_PREV`; falls back to `PLATFORM_SECRET`), `SPACE_ARCHIVE_KEY` (+`_ID`, `_PREVIOUS`), `OPENROUTER_API_KEY`, `TWILIO_*`, `WHATSAPP_*`; vars `APPLICATION_HOST_SUFFIX`, `DYNAMIC_PAGE_HOST_SUFFIX` (leave unset; pages stay disabled) |
| billing | `PLATFORM_SECRET` | Checkout/webhooks: `LEMON_SQUEEZY_API_KEY`, `LEMON_SQUEEZY_STORE_ID`, `LEMON_SQUEEZY_WEBHOOK_SECRET`, variant IDs `LEMON_SQUEEZY_{GROWTH,BUSINESS}_VARIANT_ID`, `LEMON_SQUEEZY_CUSTOMER_{GROWTH,BUSINESS}_VARIANT_ID`; Whop alternative: `WHOP_API_KEY`, `WHOP_PLATFORM_PLAN_WEBHOOK_SECRET`, `WHOP_{GROWTH,BUSINESS}_PLAN_ID`, `WHOP_CUSTOMER_{GROWTH,BUSINESS}_PLAN_ID` | `STRIPE_CONNECT_SECRET_KEY`, `MANAGED_SERVICES_OPERATOR_SECRET`. Dev checkout URL placeholder at `workers/billing/src/index.ts:331` (`checkout.naelao.com/dev/...`) must not be what production returns; `ALLOW_DEV_CHECKOUTS` stays `"false"` |
| knowledge | `PLATFORM_SECRET` | `COHERE_API_KEY` (PDF/layout ingestion fails closed without it) | `TAVILY_API_KEY`, `AUTORAG_KB_INSTANCE` |
| eval | `PLATFORM_SECRET` | - | `NAELAO_AIG_TOKEN`, `CF_API_TOKEN`, `EVAL_LLM_KEY` |
| credentials | `PLATFORM_SECRET`, `CREDENTIAL_ENCRYPTION_KEY` (losing it orphans stored credentials) | - | - |
| analytics | `PLATFORM_SECRET` | `CF_ACCOUNT_ID`, `CF_ANALYTICS_API_TOKEN` are declared as empty **plain vars** in toml; supply the token as a secret and verify a var and secret of the same name do not conflict | - |
| marketplace, portal-router, provisioner, ws-gateway, mcp-hub, artifact | `PLATFORM_SECRET` | - | mcp-hub: `COMPOSIO_API_KEY`, `PIPEDREAM_*`; ws-gateway: `ALLOWED_ORIGINS` (var) |
| sandboxes | `PLATFORM_SECRET`; var `ENVIRONMENT` (missing, B7) | - | `SANDBOX_BILLING_OPERATOR_SECRET`, `SANDBOX_RUNTIME_OPERATOR_SECRET`, var `AGENT37_RUNTIME_ENABLED` |
| notifications | `RESEND_API_KEY`, `WEBHOOK_SIGNING_SECRET` (docs and Env typing mark both required) | Resend sending domain verified in Resend (account-side, [UNVERIFIED-LIVE]); var `RESEND_FROM_ADDRESS` | `APNS_*`, `WEB_PUSH_VAPID_*`, `SLACK_BOT_TOKEN`, `DISCORD_BOT_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TWILIO_*`, `WHATSAPP_*` |
| agentport | `AGENTPORT_JWT_SECRET`, `PLATFORM_SECRET` | - | var `AGENTPORT_ISSUER` (set per env in toml) |
| email | none enforced while `NAELAO_EMAIL_ENABLED="false"` | `NEMAIL_WEBHOOK_KEY` (webhook dispatch refuses without a usable key, `workers/email/src/dispatch.ts:71`); `PLATFORM_SECRET` | vars `NAELAO_EMAIL_DOMAINS`, `NAELAO_EMAIL_BOUNCE_ADDRESS` (empty now; owner-rollout item) |
| workflows | `PLATFORM_SECRET`, `CF_ACCOUNT_ID`, `CF_API_TOKEN` | - | - |
| browser | none found in its `Env` typing (not verified beyond that) | - | - |
| admin (D) | `ADMIN_SECRET`, `PLATFORM_SECRET` | - | - |

Router-only and cross-worker vars that **must be set in the toml per environment** (not secrets):
`CORS_ALLOWLIST`, `PRODUCT_SHELL_URL` (router, spaces), `BUILDER_DASHBOARD_URL` (auth),
`PORTAL_ORIGIN` (portal-router), `MARKETPLACE_WEB_URL` (marketplace), `PLATFORM_API_URL`
(synthetics), `AGENTPORT_ISSUER` (agentport), `LLM_GATEWAY_URL` (assistant/threads),
`ENVIRONMENT` (every worker).

GitHub Actions (if the CI path is used) [REPO]: secrets `CF_API_TOKEN`, `CF_ACCOUNT_ID`,
`CF_PAGES_TOKEN`; environment-scoped variables `D1_DATABASE_ID_STAGING`, `D1_DATABASE_ID_PROD`,
`API_URL_STAGING`, `API_URL_PROD`, `DASHBOARD_URL_STAGING`, `DASHBOARD_URL_PROD`,
`EMAIL_INGRESS_DOMAIN`; protected GitHub environments `staging`, `production`.

Staleness warning: `docs/DEPLOYMENT_SECRETS.md` lists secrets from an older worker set and says
no Anthropic key is needed; `docs/staging-smoke-test.md` lists `ANTHROPIC_API_KEY`. The Env
typing above is newer; reconcile before relying on either doc.

---

## 7. Custom domain, CORS, origins and cookies

The repo assumes the apex `naelao.com` (and `naelao.app` for portal vanity hosts). If the launch
domain differs, every item below must change; `<apex>` stands for the real domain. The zone must be
active on the same Cloudflare account [UNVERIFIED-LIVE].

### 7.1 Hostname plan (what exists in config today)

| Surface | Repo expectation | Mechanism |
|---|---|---|
| Public API (router) | `api.naelao.com` (prod), `api.staging.naelao.com` (staging) - `infra/release/deployment-manifest.json` `healthProbes.apiBaseUrl`; `workers/synthetics/wrangler.toml:24,35` | **Not declared** in router toml (B11): add a Custom Domain in the dashboard or `routes = [{ pattern = "api.<apex>", custom_domain = true }]` in `[env.production]` |
| AgentPort | `agentport.naelao.com` / `agentport-staging.naelao.com` | **Declared**: `workers/agentport/wrangler.toml:43-45, 59-61` (`zone_name = "naelao.com"`) |
| Shell | `app.naelao.com` / `staging-app.naelao.com` | Pages custom domain (not in any config) |
| Dashboard | `dash.naelao.com` / `staging-dash.naelao.com` | Pages custom domain |
| Portal | `portal.naelao.com` / `staging-portal.naelao.com` (+ `portal.naelao.app` in portal-router) | Pages custom domain |
| WebSocket gateway | none declared; shell reads `NEXT_PUBLIC_WS_GATEWAY_URL` and opens `<base>/ws` | Add a Custom Domain (e.g. `ws.<apex>`) and use a `wss://` base |
| MCP hub | `mcp.naelao.com/connectors/{whop,gumroad}` hard-coded (`workers/mcp-hub/src/index.ts:53`, `workers/agents/src/connectors/catalogue.ts:185`) | Only if connectors are used; deferrable |
| LLM gateway | `llm.naelao.com` (assistant/threads) | Deferrable; no Worker in repo |

Staging hostnames are not self-consistent (`api.staging.*` vs `staging-app.*` vs `agentport-staging.*`):
pick one scheme and edit the manifest, CORS lists and routes together.

### 7.2 Code and config to change for a new domain (file:line)

- **Router CORS allowlist** (exact-match, never `*`): `workers/router/wrangler.toml:11` (dev, includes `*.pages.dev`), `:97` (staging), `:101` (production: `https://dash.naelao.com,https://portal.naelao.com,https://app.naelao.com,https://naelao-marketplace.pages.dev`). The check lives in `workers/router/src/index.ts:192-215` (preflight/ACAO, `Allow-Credentials: true`) and is re-applied to cookie-authenticated mutations at `:1011-1015` (`"Cookie requests require an authorized origin"`). Also `PRODUCT_SHELL_URL` at `:12, :97, :101`.
- **Dynamic origins**: `isDynamicOriginAllowed` (`workers/router/src/index.ts:155-190`) allows `{slug}.<apex>` for active `products.product_slug` and custom hosts in `space_domains`; apex comes from `PRODUCT_SUBDOMAIN_APEX` (type at `:19`, default `"naelao.com"` at `:170`, not set in any toml). Set it for a non-`naelao.com` apex. Results are cached 60 s in KV `CONFIG`.
- **Spaces**: `workers/spaces/wrangler.toml:48` (top), `:208` (staging, currently `""`), `:231` (**production still `https://naelao-shell.pages.dev`**) `PRODUCT_SHELL_URL` - used to build sign-in/verify links (`workers/spaces/src/product-end-user-routes.ts:29`). `workers/spaces/src/cf-saas.ts:85` forbids tenant custom hostnames under `naelao.com`; change the literal if the apex changes.
- **WebSocket origin check**: `workers/ws-gateway/src/index.ts:12` (`ALLOWED_ORIGINS` var, not in toml) and `:43` (hard-coded default: any `*.naelao.com`). A new apex needs `ALLOWED_ORIGINS` in both `[env.*].vars`.
- **Agents**: connector return-URL trust list hard-codes `naelao.com`/`naelao.app` (`workers/agents/src/index.ts:7078`); `PUBLIC_AGENTS_URL` (`:503`) is unset (OAuth start degrades, never guesses).
- **Auth**: `BUILDER_DASHBOARD_URL` (`workers/auth/wrangler.toml:45, 52`).
- **AgentPort issuer**: `AGENTPORT_ISSUER` (`workers/agentport/wrangler.toml:24, 32, 48`; code defaults at `workers/agentport/src/core/routes.ts:155, 206`; SDK/CLI defaults `packages/agentport-sdk/src/index.ts:170-234`, `packages/agentport-cli/src/agentport.js:2`). Changing the issuer invalidates previously issued credentials tied to the old issuer - treat as a migration if any exist [UNVERIFIED-LIVE].
- **Other host literals**: `workers/marketplace/wrangler.toml:26,29,36` (`*.pages.dev`), `workers/portal-router/wrangler.toml:14,17,20` and `workers/portal-router/src/index.ts:130,191` (`.naelao.app`), `workers/synthetics/wrangler.toml:21,24,35`, `workers/assistant/wrangler.toml:26,29`, `workers/threads/wrangler.toml:25,28`, `workers/billing/src/index.ts:331`, `apps/dashboard/src/lib/product-url.ts:9`, `apps/marketplace-web/src/app/layout.tsx:30`, `apps/portal/src/app/catalog/page.tsx:1`.
- **Health probe pins**: `infra/release/deployment-manifest.json` `healthProbes.apiBaseUrl` / `agentPortBaseUrl`; `probe_deployment_health.py` rejects an `API_BASE_URL` that differs from the manifest, so edit the manifest and the `API_URL_*` GitHub variables together.
- **Build-time vars** (section 1.2) in both workflows: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_DASHBOARD_URL`, `NEXT_PUBLIC_PRODUCT_SHELL_URL` (hard-coded `https://app.naelao.com` / `https://staging-app.naelao.com` in the workflow YAML).

**Cookies**: no cookie sets a `Domain=` attribute, so all are host-only [REPO]. Desk-Drop cookies
(`workers/spaces/src/routes/desk-drop.ts:24,83,96`) are `HttpOnly; Secure; SameSite=None` on the
API host; AgentPort's session cookie (`workers/agentport/src/index.ts:33`) is `HttpOnly; Secure;
SameSite=Lax` on the AgentPort host. The shell proxies `/v1/*` through its own origin
(`apps/shell/src/app/api/naelao/[...path]/route.ts`, comment: "Keep Desk-Drop cookies on the shell's
own origin"), so a shell host and an API host on different registrable domains still work, and no
cookie-domain setting needs to change; third-party-cookie browser behavior for the `SameSite=None`
cookie was not tested. Both cookies require HTTPS.

### 7.3 Steps (owner-executed, on Workers Paid)

1. Confirm the zone is active in the account and the Paid plan is on (dashboard; read-only).
2. Decide the hostname plan (7.1) and the apex; apply the 7.2 edits in one reviewed commit.
3. Router: attach `api.<apex>` as a Custom Domain (DNS record and certificate are created by Cloudflare). Verify `curl -i https://api.<apex>/health`.
4. AgentPort: the toml route needs a proxied DNS record for the hostname to exist in the zone (Routes, unlike Custom Domains, do not create it) [UNVERIFIED-LIVE]; create it, then deploy.
5. ws-gateway: attach `ws.<apex>`; set `ALLOWED_ORIGINS`; build the shell with `NEXT_PUBLIC_WS_GATEWAY_URL=wss://ws.<apex>`.
6. Pages: create projects (`naelao-shell`, `naelao-dashboard`, staging twins), attach `app.<apex>` / `dashboard.<apex>` (Pages > project > Custom domains; CNAME to `<project>.pages.dev`). Set the shell's runtime `NAELAO_API_URL` and the build-time vars.
7. After the custom domains work, set `workers_dev = false` for `router`, `agents`, `sandboxes` in `[env.production]` (they currently inherit the default, so a `*.workers.dev` URL is live; the other Workers already set `false` and rely on it, e.g. comments at `workers/router/src/index.ts:1370, 1635`). Keep `ws-gateway` public.
8. Keep the legacy `naelao-shell.pages.dev` and unsuffixed workers running until rollback is no longer needed (section 8.4); do not delete them.

---

## 8. Staging-first sequence, smoke checks, rollback

Existing health endpoints [REPO]: router `GET /health` (`status:"ok"`, `env`, `ts`) and
`GET /health/dependencies` (aggregate `{ok, checked, failed}`; 200 only if all 11 services answer
`status:"ok"`, matching `service` and `env`); every L1 worker serves `GET /health` internally
(auth, spaces, agents, billing, knowledge, eval, credentials, analytics, marketplace, portal-router,
sandboxes, browser, provisioner, email, agentport) but, with `workers_dev=false`, only through the
router's dependency check; `agentport` also publicly at its route. `ws-gateway`, `artifact`,
`mcp-hub`, `notifications`, `workflows` expose no `/health` in the files checked
(`grep` over `src/index.ts`), so verify those with `wrangler tail` and a functional call.
Router health requires `JWT_SECRET` and `PLATFORM_SECRET` (the middleware runs first).

### 8.1 Sequence

Pre-flight (no remote writes): `pnpm install --frozen-lockfile`; `pnpm turbo run build`;
`pnpm --recursive --parallel typecheck`; `pnpm --filter "@naelao/tests" test`; the Python/Node validators
from `deploy-prod.yml` preflight - all expected to **fail until B1-B6 are fixed** (this is correct).

| Step | Action (owner-authorized) | Smoke check before continuing |
|---|---|---|
| S0 | Read-only inventory: `collect_cloudflare_resource_receipts.py`; list existing Workers/DO/queues/D1 level; record deployed versions (`wrangler deployments list`) of the legacy workers | Receipts validate; legacy state recorded |
| S1 | Create staging D1 (+KV), queues, R2, Vectorize (section 1.3, `-staging` names); fix B1-B8 | `validate_wrangler_env_isolation.py`, `validate_environment_resources.py`, `validate_rendered_environment_resources.mjs`, manifest validators all pass |
| S2 | Baseline (empty) -> `release_migrations.py --environment staging` to 0310 | Runner reports all applied; the CI zero-row probes pass; `SELECT filename FROM naelao_release_migrations ORDER BY filename` has 310 rows |
| S3 | Secrets on every staging worker (section 6); then deploy staging Workers in section 3 order (agents needs Docker + `node scripts/stage-agent-container-deps.mjs`) | Per worker: deploy exits 0; `wrangler tail --env staging` shows no startup error |
| S4 | Router custom domain `api.staging.<apex>` | `curl https://api.staging.<apex>/health` -> `{"status":"ok","env":"staging",...}`; `/health/dependencies` -> `{"ok":true,"checked":11,"failed":0}` (will be 503 until B7 is fixed); `python3 infra/scripts/probe_deployment_health.py --environment staging` |
| S5 | AgentPort route | `curl https://agentport-staging.<apex>/health` -> `service:"AgentPort"`, `env:"staging"` |
| S6 | Staging Pages: shell, dashboard (build with staging vars) | Browser load; no request to `localhost:8787`; CORS preflight from the staging origins returns the exact `Access-Control-Allow-Origin` and a disallowed origin returns an empty one |
| S7 | Run `docs/staging-smoke-test.md` journeys (register/login, create product, end-user signup, chat run, billing in Lemon Squeezy test mode), updating its stale secret list first | Each journey's expected status; AI Gateway shows the call; a created space reaches `active` (proves `provisioner`); logs clean |
| S8 | Let crons run 10-15 min | `queue_health_checks` and `synthetic_check_state` (if synthetics deployed) populate; no error loops in `wrangler tail` |
| S9 | Owner approval, then repeat S2-S6 for production: separate prod baseline (reviewed against inspected live DB), backup bookmark first (5.1), destructive-set sign-off (5.4), prod secrets, workers, domains, Pages | Same checks against `api.<apex>`, `app.<apex>`, `dashboard.<apex>`, plus `probe_deployment_health.py --environment production` |
| S10 | Flip flags only after acceptance, one at a time, staging first | Per-flag acceptance in `managed-services-acceptance.md` |

### 8.2 What the probes do not prove

They prove release health responses only (`release-and-environment-safety.md`), not customer
journeys, provider webhooks (Lemon Squeezy, Resend, Telnyx, Cloudflare Email routing - all
account-side and unverified), secret presence or account limits.

### 8.3 Rollback

There is no automatic rollback (`release-and-environment-safety.md`).

- **Worker code**: `npx wrangler deployments list --env production --config workers/<w>/wrangler.toml`, then `npx wrangler rollback [version-id] --env production --config workers/<w>/wrangler.toml` (also `wrangler versions list`). Roll back in reverse dependency order (router first, then spaces/agents consumers). Rollback across a Durable Object migration (agents, spaces, browser, artifact, router, ws-gateway first deploys) is not expected to work and does not revert DO state [UNVERIFIED-LIVE]; for those, fix forward or disable via flag.
- **Flags**: set the var back to `"false"` and redeploy that Worker; this is the preferred first response.
- **Pages**: promote the previous deployment (Pages > Deployments > Rollback) or redeploy the previous build; shell/dashboard custom-domain issues can be backed out by removing the custom domain (the `*.pages.dev` URL and the legacy project stay available).
- **Domain cutover**: until step S9 completes, the legacy workers and `naelao-shell.pages.dev` keep serving. Re-pointing `api.<apex>` to the old router (or removing the custom domain) is the fastest user-facing rollback.
- **D1**: never reverse a migration. A bad data change is recovered with a recorded Time Travel bookmark (`wrangler d1 time-travel restore`, destructive, owner-only) or the export taken in 5.1. After 0151/0073 on the shared DB, code rollback to the legacy runtime is **not** safe (5.4).
- **Queues/Workflows**: in-flight messages stay in the queue across a code rollback; consumers must tolerate old and new shapes (expand/contract).

### 8.4 Cutover decision needed from the owner (B12)

1. **New scripts (`-production`)**: matches the workflows and isolation validators; the old site keeps running until the domain moves; DO state in the legacy scripts (spaces, agent DOs, sessions) does **not** transfer, and any DB shared with the legacy runtime must not be migrated destructively. Needs a fresh or copied DB.
2. **Reuse the unsuffixed names** (deploy with the top-level config): keeps DO state, but ships `ENVIRONMENT="development"` and localhost CORS, and cannot pass the workflows' `--env` guard - not recommended.

Whether production already contains real customer data worth keeping is [UNVERIFIED-LIVE]; the
answer decides which option and whether a data migration plan is required.

---

## 9. Risks

1. **Shared database / KV** (B1): a staging run would write to production data and the live site breaks on destructive migrations (5.4). Highest risk; do not proceed until separated.
2. **Fresh database**: replay of 0001-0310 succeeded on in-memory SQLite [LOCAL] but untested on D1; `GENERAL` project/Launchpad bootstrap runs on first Launchpad lookup or cron (`workers/spaces/wrangler.toml` comment near line 50; requires `NAELAO_DASHBOARD_TENANT_ID` to be an existing active org, and "existing differently named roots require an explicit migration first").
3. **Old database**: unknown applied level; manifest gap (B3) means the runner cannot even adopt a baseline for 0283+; 0073/0151/0164/0166 destroy data (5.4); two `0092` files and a missing `0190` make "number X applied" reasoning unsafe, so baselines must list files, not numbers.
4. **Legacy data in DOs and KV**: new script names start empty (B12); KV namespaces are shared by ID, so a new production Worker reads the **same** KV keys the old Workers wrote (including `SESSION_REVOCATION`, `NONCE_STORE`, `QUOTA_CACHE`) - stale-format or cross-environment entries are possible while B1 stands.
5. **Health probe false negative** from sandboxes (B7) and an `agents` deploy blocked by `naelao-calls` (B5), Docker/staging step (B8), or `naelao-email` missing from workflows (B4).
6. **Circular service bindings** may require two-phase bootstrap (section 3) [UNVERIFIED-LIVE].
7. **Crons start immediately**: `agentport`, `email`, `synthetics` every minute, `agents`/`billing`/others every 5 min or hourly; they hit D1 on day one. `sweeper` (03:00 UTC) purges; deploy it last and review its scope first.
8. **Public internal workers**: `agents` and `sandboxes` have no `workers_dev=false` (B11); they rely on HMAC internal tokens, but disable the public `workers.dev` URL once the custom domain works.
9. **Secrets split**: `PLATFORM_SECRET` mismatch across workers yields 401/403 on every internal hop and a `/health/dependencies` failure only for workers that verify it; `analytics` declares token vars as plain vars (secret/var name conflict behavior unverified).
10. **Dashboard/shell pointing at wrong hosts**: workflows do not set `NEXT_PUBLIC_SHELL_URL`; spaces production `PRODUCT_SHELL_URL` still points at `naelao-shell.pages.dev`; missing `NEXT_PUBLIC_API_URL` bakes `localhost:8787`.
11. **Provider-side readiness not in repo**: Naelao Email domain/R2/secret/routing, Resend domain verification, Lemon Squeezy store/webhook/variants, Whop plans, Telnyx pricing, Cloudflare AI Gateway (`naelao-gateway`, account `12e352db...` is hard-coded in `agents` and `eval` vars), operator approvals and prices - all owner rollout items, none verified.
12. **`llm.naelao.com`** is referenced by assistant/threads (deferrable) but no Worker for it exists in the repo.

### 9.1 Workers Paid limits that matter (provider facts, [UNVERIFIED-LIVE]; re-check current Cloudflare docs)

- **Plan prerequisites**: Durable Objects with SQLite storage, Queues, Containers (agents: the single DynamicSandboxDO application, base image max 5 via `DYNAMIC_CONTAINER_MAX_INSTANCES`), Workflows, Browser Rendering (browser worker), Vectorize (7 indexes + 7 staging) and Workers AI all need the Paid plan or usage billing. Account-level container concurrency (vCPU/memory/disk) and image-registry limits were not checked.
- **Bundle size** (Paid ~10 MB gzipped, Free ~3 MB): [LOCAL] `wrangler deploy --dry-run --env=production` reported router 4,416 KiB total / 3,246 KiB gzip, spaces 14,257 KiB / 2,361 KiB, billing 451 KiB / 92 KiB. agents could not be measured (Docker required); `bundle-check.yml` enforces an 8 MB CI budget.
- **CPU time and subrequests**: no `[limits]` block in any toml, so platform defaults apply; agents and spaces are large request handlers and Workflows/Queues consumers fan out via service bindings, which count as subrequests.
- **Cron triggers**: 14 production crons across 11 Workers (list in section 4) plus 12 staging; check the account cap.
- **Observability**: no `[observability]` block in any rendered config [LOCAL]; add it (or use `wrangler tail`) before launch or logs are short-lived.
- **D1**: per-database size cap and Time Travel retention depend on plan; the live DB's size is unknown. One database serves 25 workers; D1 is single-writer per database, so cron-heavy workers (agentport, email, synthetics every minute) compete with request traffic.
- **Worker/DO counts**: 29 Workers x 2 envs = 58 scripts; 14 DO classes on agents, 9 on spaces. Well within documented per-account caps but unverified for this account.

---

## Staging deploy log (2026-11-29, owner-authorized, live evidence)

Account `12e352db...` is on **Workers Free** (live API errors: Containers require Workers Paid; 5 cron triggers per account).
Pre-change inventory (legacy resources only) was saved outside the repo; no existing resource was touched.

**Created (new):**
- Staging: D1 `naelao-platform-staging` (`739edf99-bbd5-4038-9e75-20f04c6fa9cd`), 11 KV `naelao-<binding>-staging`, 14 queues (`*-staging`), 7 R2 (`*-staging`), 7 Vectorize (`*-staging`, dims 768/1024/1536 cosine copied from the legacy index of the same stem).
- Production (resources only, nothing deployed or migrated): D1 `naelao-platform-production`, 11 KV `naelao-<binding>-production`, queues `naelao-analytics`, `naelao-channel-sessions-dlq`, `naelao-events-production`, `naelao-events-dlq-production`, `naelao-notifications-queue-production`, `naelao-notifications-dlq-production`; R2 `naelao-browser-artifacts`, `naelao-email-raw-production`, `naelao-repository-objects`.
- **Production names that ALREADY EXIST in the account (legacy; not reused, not created)**: queues `naelao-agent-ticks`, `naelao-agent-ticks-dlq`, `naelao-billing-events`, `naelao-billing-events-dlq`, `naelao-channel-sessions`, `naelao-dlq`, `naelao-provisioning-dlq`, `naelao-provisioning-queue`; R2 `naelao-agent-scripts`, `naelao-artifacts`, `naelao-exports`, `naelao-kb`; all 7 Vectorize indexes. The production config names collide with the legacy stack; owner must decide on renaming the production stems (for example `-production` suffix) before a production deploy.
- IDs applied with `apply_stack_ids.py` (0 placeholders remain, both envs). Baselines `infra/release/baselines/{staging,production}.json` emitted for the empty DBs. Staging migrated 0001-0310 (310 ledger rows, runner verified). Production D1 not migrated.

**Deployed (staging):** email, ws-gateway, analytics, portal-router, agentport (script uploaded; route failed, zone `naelao.com` not in account), spaces, auth, knowledge, billing, credentials, notifications, browser, mcp-hub, sandboxes, eval, marketplace, provisioner, workflows, router. Cron triggers failed to attach on billing, spaces, sandboxes, workflows (Free plan 5-cron limit); code versions are live.
`naelao-agents-staging` is a **placeholder** Worker (503) so service bindings resolve; the real agents deploy built all four images locally but failed at `containers/me` (Workers Paid required). `artifact` not deployed (needs agents DO classes). Not deployed: admin, assistant, threads, sweeper, synthetics, security-gateway, connectors.
Service-binding rule confirmed live: a binding to a missing script is rejected (code 10143); placeholder bootstrap for cycles was only needed for agents.
Pages: `naelao-dashboard-staging` created and deployed (https://naelao-dashboard-staging.pages.dev, HTTP 200, built with API URL = router workers.dev). Shell build fails: every `/p/[slug]/*` route lacks `export const runtime = 'edge'` (repo fix needed), so `naelao-shell-staging` was not created. `next-on-pages` also needs `pnpm turbo run build --filter=...^...` first (`@naelao/ui` unresolved otherwise).
Secrets set on staging workers: `PLATFORM_SECRET` (all deployed), `JWT_SECRET` (router, auth), `CREDENTIAL_ENCRYPTION_KEY`, `AGENTPORT_JWT_SECRET`, `WEBHOOK_SIGNING_SECRET`, `NEMAIL_WEBHOOK_KEY` (random, values kept outside the repo).
Owner-needed: RESEND/ANTHROPIC/COHERE/LEMON_SQUEEZY keys, CF_ACCOUNT_ID/CF_API_TOKEN for workflows, Workers Paid plan, `naelao.com` zone for routes and CORS (router CORS allowlist does not include the pages.dev origin), production resource-name decision.

**Smoke:** router `/health` 200 `{"status":"ok","env":"staging"}`; `/health/dependencies` 503 `checked:11 failed:3` (agents is the placeholder; the other two are not identified, aggregate response only); agentport `/health` unreachable (`workers_dev=false`, route not attached). `collect_cloudflare_resource_receipts.py` stops on production Durable Objects (production workers not deployed), so no receipts were committed.

### Production resource names to create (renamed 2026-11-29; repo-only change, nothing created or deployed)

The legacy account stack already owns the unsuffixed names listed above, so the `[env.production]` blocks of the Wrangler TOMLs (producers, consumers, dead-letter queues, R2 and Vectorize bindings), `infra/environment/resource-map.json` and `infra/terraform/main.tf` now use a `-production` suffix, matching the `-staging` convention. Legacy top-level blocks and staging are unchanged. Run `wrangler login` against the target account and create these before the first production deploy (all are new names, so none of them touches a legacy resource):

```bash
# Queues (consumer and producer names are identical; DLQs are named in dead_letter_queue)
for q in naelao-agent-ticks-production naelao-agent-ticks-dlq-production \
         naelao-billing-events-production naelao-billing-events-dlq-production \
         naelao-channel-sessions-production naelao-dlq-production \
         naelao-provisioning-queue-production naelao-provisioning-dlq-production; do
  npx wrangler queues create "$q"
done

# R2 buckets
for b in naelao-agent-scripts-production naelao-artifacts-production \
         naelao-exports-production naelao-kb-production; do
  npx wrangler r2 bucket create "$b"
done

# Vectorize: dimensions and metric must equal the staging index of the same stem
# (staging indexes were copied from the legacy index; read them with `npx wrangler vectorize get <name>-staging`).
# Replace each DIMS with 768, 1024 or 1536 as reported there; metric is cosine.
npx wrangler vectorize create naelao-kb-vectors-production      --dimensions=DIMS --metric=cosine
npx wrangler vectorize create naelao-kb-prod-production         --dimensions=DIMS --metric=cosine
npx wrangler vectorize create naelao-semantic-cache-production  --dimensions=DIMS --metric=cosine
npx wrangler vectorize create naelao-agent-memory-production    --dimensions=DIMS --metric=cosine
npx wrangler vectorize create naelao-agent-scripts-production   --dimensions=DIMS --metric=cosine
npx wrangler vectorize create naelao-platform-docs-production   --dimensions=DIMS --metric=cosine
npx wrangler vectorize create naelao-space-types-production     --dimensions=DIMS --metric=cosine
```
Knowledge search filters on metadata, so its index also needs these fields, created **before** documents are added
(vectors written earlier are not found through them; re-index those documents):

```bash
for f in space_id tenant_id project_id visibility doc_id; do
  npx wrangler vectorize create-metadata-index naelao-kb-vectors-production --property-name=$f --type=string
done
```


Already created with their final names and kept unchanged: queues `naelao-analytics`, `naelao-channel-sessions-dlq`, `naelao-events-production`, `naelao-events-dlq-production`, `naelao-notifications-queue-production`, `naelao-notifications-dlq-production`; R2 `naelao-browser-artifacts`, `naelao-email-raw-production`, `naelao-repository-objects`. After creating the new resources, re-run `python3 infra/scripts/validate_environment_resources.py --write-source-map` only if Wrangler TOMLs change again, then collect receipts.

Code note: the agents queue handler now recognises the channel-sessions queue in every environment (`naelao-channel-sessions`, `-staging`, `-production`); before this it matched only the unsuffixed name. Router staging CORS now also allows `https://naelao-dashboard-staging.pages.dev` and `https://naelao-shell-staging.pages.dev`. The shell `/p/[slug]/*` routes run on the Edge Runtime (segment config on `apps/shell/src/app/p/[slug]/layout.tsx`), so `next-on-pages` builds.

### Staging follow-up log (2026-11-29, owner-authorized, live evidence)

- **Production resources created (new names only, none pre-existed)**: queues `naelao-agent-ticks-production`, `naelao-agent-ticks-dlq-production`, `naelao-billing-events-production`, `naelao-billing-events-dlq-production`, `naelao-channel-sessions-production`, `naelao-dlq-production`, `naelao-provisioning-queue-production`, `naelao-provisioning-dlq-production`; R2 `naelao-agent-scripts-production`, `naelao-artifacts-production`, `naelao-exports-production`, `naelao-kb-production`; Vectorize (cosine, dims read from the matching `-staging` index) `naelao-kb-vectors-production` 1024, `naelao-kb-prod-production` 1024, `naelao-semantic-cache-production` 1024, `naelao-agent-memory-production` 768, `naelao-agent-scripts-production` 768, `naelao-platform-docs-production` 1536, `naelao-space-types-production` 1536. Nothing deployed to production; no existing resource touched.
- **Router staging redeployed** (version `d33c6786-899b-42f1-85de-112ea34b4122`) with the new CORS allowlist. `naelao-agents-staging` placeholder left untouched.
- **Shell**: `pnpm turbo run build --filter='@naelao/shell^...'` then `next-on-pages` from `apps/shell` built. New Pages project `naelao-shell-staging` (production branch `main`) created and deployed: https://naelao-shell-staging.pages.dev returns HTTP 200. Note: `wrangler pages project create` delegated to Workers deploy and failed in this wrangler (4.149.0) until `--force` was passed once (create) and for deploy.
- **Smoke**: router `/health` 200 `{"status":"ok","env":"staging"}`; `/health/dependencies` 503 `checked:11 failed:3` (unchanged). The endpoint returns only counts. Per-worker `/health` could not be probed: all staging workers have `workers_dev=false` (workers.dev returns 404 / error 1042). Router checks 11 bindings (auth, spaces, knowledge, eval, agents, credentials, analytics, billing, marketplace, portal-router, sandboxes) and requires `status=ok`, `service` equal to the binding name and `env` equal to `staging`. Source of all 11 workers returns that shape and every staging block sets `ENVIRONMENT`, so the two non-agents failures are **not identified**: agents is the 503 placeholder (known cause). Next step: temporarily log per-service results or add a staging-only authenticated diagnostics route, or `wrangler tail` each worker while hitting `/health/dependencies`.

### Default product and test account on a fresh stack (staging done 2026-11-29, live evidence)

Product creation through the API is retired (`POST /v1/spaces` returns 410) and `ensureLaunchpad` only creates slug `launchpad`, so the shell's default product (`NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG=naelao`, which rewrites `/` to `/p/naelao`) is seeded as a registry row. Repeatable steps (production needs separate owner authorization and `CONFIRM_PRODUCTION=yes`):

1. Register the owner: `POST $ROUTER/v1/auth/register {email,password,org_name}`. It needs no email service (staging returned 201 with RESEND unset) and creates the org that becomes the product tenant.
2. Seed the product: `infra/scripts/seed_default_product.sh <staging|production> <owner-email> [slug] [name]`. It inserts `products(id, tenant_id, spacetype_id='launchpad', name, product_slug, status='active', config_json='{}')` with `ON CONFLICT(product_slug) DO NOTHING`, mirroring `workers/spaces/src/launchpad-bootstrap.ts`, then prints the row.
3. Check: `GET $ROUTER/v1/products/by-slug/naelao` returns 200 with `product_name`.
4. Build and deploy the shell with `NEXT_PUBLIC_API_URL=$ROUTER NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG=naelao`, then end users sign up at `/signup`. Signup returns a session immediately; email verification only gates the signup-credit grant (banner "Verify your email address" stays, `RESEND_API_KEY` is still missing).

Staging result: product `naelao` id `98fbb3f1-8635-4faa-b203-84a9437a9525`; `/` loads the sign-in page, signup succeeds, and `/spaces` renders the workspace (Spaces list, model benchmarks, New Space dialog). No LLM key is involved in these pages; creating a Space and chat runs were not exercised. Fixed in `apps/shell/.../(shell)/layout.tsx`: in single-product mode the browser pathname has no `/p/<slug>` prefix, so a user with no Spaces was stuck on "Opening your Spaces..."; routes are now compared below the prefix. One benign 401 remains on `GET /api/naelao/v1/desk-drop/session` while signed out. Test credentials are kept outside the repo.

---

## Appendix A. Migration list (infra/migrations, 310 files, lexical order)

Files 0283-0310 are not in `infra/release/schema-manifest.json` (B3).

```
0001_users.sql
0002_orgs.sql
0003_spaces.sql
0004_billing.sql
0005_audit.sql
0006_kb_documents.sql
0007_billing_meters.sql
0008_events_queue_log.sql
0009_audit_log_v2.sql
0010_notifications.sql
0011_triggers.sql
0012_mcp_servers.sql
0013_space_type_tools.sql
0014_eval.sql
0015_artifacts.sql
0016_webhook_subscriptions.sql
0017_idempotency_keys.sql
0018_active_sessions.sql
0019_oauth_providers.sql
0020_service_accounts.sql
0021_space_members.sql
0022_api_key_scopes.sql
0023_feature_flags.sql
0024_do_registry.sql
0025_gdpr_requests.sql
0026_marketplace.sql
0027_threads.sql
0028_agi_runs.sql
0029_thread_sessions.sql
0030_token_version.sql
0031_platform_failures.sql
0032_usage_events_idempotency.sql
0033_reseller_accounts.sql
0034_space_hierarchy.sql
0035_commerce.sql
0036_ls_product_id.sql
0037_mcp_servers_auth.sql
0038_channel_links.sql
0039_channel_links_project.sql
0040_space_credentials.sql
0041_scheduled_jobs.sql
0042_scheduled_jobs_failures.sql
0043_scheduled_jobs_agent_goal.sql
0044_naelao_product.sql
0045_builder_dashboard_api.sql
0046_product_end_user_credentials.sql
0047_business_memberships.sql
0048_admin_schema_fixes.sql
0049_business_subscriptions.sql
0050_webhook_idempotency.sql
0051_kb_documents_project.sql
0052_webhook_idempotency_event_type.sql
0053_payout_requests.sql
0054_password_reset_tokens.sql
0055_email_verification.sql
0056_bizsvc_custom_domain_index.sql
0057_builder_password_reset_tokens.sql
0058_product_end_users_deleted_at.sql
0059_spaces_last_digest_sent_at.sql
0060_mcp_server_connector_provider.sql
0061_reseller_ledger_kind.sql
0062_subscriptions_lemon_squeezy.sql
0063_payment_connections.sql
0064_whop_sub_merchants.sql
0065_whop_kyc_onboarding.sql
0066_payout_request_expiry.sql
0067_subscriptions_whop_platform_plan.sql
0068_eval_run_model.sql
0069_credential_sharing_and_product_tier.sql
0070_channel_pairings.sql
0071_scheduled_job_runs.sql
0072_org_quota_overage.sql
0073_project_scoped_automation.sql
0074_items_45_87_security_models.sql
0075_phase1_runtime_security.sql
0076_connector_alias_hardening.sql
0077_three_tier_connector_scopes.sql
0078_template_subscriptions.sql
0079_fde_graduation.sql
0080_whatsapp_passwordless_auth.sql
0081_workflow_budget_reservations.sql
0082_project_bound_credentials.sql
0083_marketplace_conformance_receipts.sql
0084_marketplace_forks.sql
0085_desk_drop.sql
0086_developer_settlement.sql
0087_blueprint_export_jobs.sql
0088_fde_royalty_events.sql
0089_marketplace_license_sales.sql
0090_marketplace_license_overpayments.sql
0091_template_royalty_provider_refs.sql
0092_marketplace_template_subscriptions.sql
0092_mcp_connector_provider_pin.sql
0093_email_reply_routes.sql
0094_agent_email_addresses.sql
0095_web_push_subscriptions.sql
0096_product_end_user_language.sql
0097_customer_voice_telephony.sql
0098_llm_token_reservations.sql
0099_channel_model_overrides.sql
0100_email_attachment_ocr_usage.sql
0101_customer_voice_purchase_quotes.sql
0102_channel_attachments.sql
0103_channel_extension_bindings.sql
0104_kb_external_publications.sql
0105_scheduled_job_dispatch_claims.sql
0106_scheduled_job_quiet_hours.sql
0107_project_steward_daily_runs.sql
0108_project_steward_decisions.sql
0109_usage_events_v2.sql
0110_workflow_usage_dimensions.sql
0111_extension_publisher_keys.sql
0112_extension_provider_connections.sql
0113_whatsapp_extension_phone_routing.sql
0114_thread_last_active_at.sql
0115_sweeper_fairness_cursors.sql
0116_space_suspension_reason.sql
0117_org_suspension_reason.sql
0118_gdpr_erasure_outbox.sql
0119_portal_domains.sql
0120_synthetics_storage.sql
0121_space_provisioning_leases.sql
0122_platform_assistant_sessions.sql
0123_builder_reset_token_expiry_index.sql
0124_project_scoped_agent_email_addresses.sql
0125_subscription_event_ordering.sql
0126_space_provisioning_outbox.sql
0127_launchpad_order_seat_user_id.sql
0128_space_workspace_cleanup_marker.sql
0129_website_connections.sql
0130_assistant_communications.sql
0131_assistant_phones.sql
0132_assistant_sms_verification.sql
0133_phone_extension_handlers.sql
0134_assistant_live_calls.sql
0135_assistant_coordination.sql
0136_phone_provider_identity.sql
0137_telnyx_ingress_receipts.sql
0138_telnyx_usage_receipts.sql
0139_telnyx_cost_polling.sql
0140_telnyx_live_calls.sql
0141_managed_carrier_billing.sql
0142_managed_phone_rentals.sql
0143_managed_telnyx_inbound_costs.sql
0144_space_blackboard.sql
0145_blackboard_requests.sql
0146_blackboard_events.sql
0147_blackboard_event_receipts.sql
0148_blackboard_delivery.sql
0149_blackboard_wake.sql
0150_blackboard_sharing_policy.sql
0151_retire_business_commerce.sql
0152_decision_call_reservations.sql
0153_decision_provider_usage_receipts.sql
0154_blackboard_wake_acceptance.sql
0155_telnyx_extension_calls.sql
0156_product_registry.sql
0157_product_registry_cutover.sql
0158_agentport_registry.sql
0159_agentport_api_keys.sql
0160_agentport_developer_identity.sql
0161_agentport_channels_threads.sql
0162_agentport_signed_identity.sql
0163_agentport_provider_auth.sql
0164_agentport_channel_message_refs.sql
0165_agentport_oauth.sql
0166_drop_agentport_message_store.sql
0167_agentport_apps_capabilities.sql
0168_agentport_client_neutral_host_resources.sql
0169_agentport_email_accounts.sql
0170_agentport_email_channels.sql
0171_agentport_event_notifications.sql
0172_assistant_agentmail_accounts.sql
0173_sandboxes_platform.sql
0174_sandbox_workspace_bridge.sql
0175_sandbox_workspace_revision.sql
0176_phase6_erasure_reconciliation.sql
0177_provider_deletion_manual_receipts.sql
0178_workspace_erasure_backup_exports.sql
0179_managed_services_control_plane.sql
0180_managed_service_credit_reservations.sql
0181_managed_service_ownership_and_audit.sql
0182_managed_service_plan_entitlements.sql
0183_managed_service_reconciliation_schedule.sql
0184_sandbox_connection_verification.sql
0185_sandbox_agent37_lifecycle.sql
0186_workspace_live_runtime_authority.sql
0187_workspace_runtime_erasure_registry.sql
0188_managed_service_model_entitlements.sql
0189_project_main_runtime_registry.sql
0191_sandbox_provider_cost_receipts.sql
0192_managed_service_provider_cost_receipts.sql
0193_agentport_assistant_routing.sql
0194_agentport_scoped_managed_service_spend.sql
0195_telnyx_number_order_journal.sql
0196_higgsfield_customer_owned_media.sql
0197_project_main_runtime_allocation_tokens.sql
0198_project_main_runtime_profiles.sql
0199_sidecar_runtime_execution_profiles.sql
0200_telnyx_number_order_reconciliation.sql
0201_managed_service_meter_outbox.sql
0202_telnyx_managed_service_account_registry.sql
0203_telnyx_number_release_reconciliation.sql
0204_workspace_browser_profile_erasure_registry.sql
0205_workspace_browser_session_erasure_registry.sql
0206_workspace_runtime_snapshot_retention.sql
0207_managed_service_provider_cost_observations.sql
0208_managed_service_agentport_link_state.sql
0209_managed_service_model_price_contract.sql
0210_managed_model_operation_results.sql
0211_managed_service_cost_budgets.sql
0212_userport_agentport_connector_sync.sql
0213_sandbox_agentport_computer_shares.sql
0214_agent37_provider_usage_snapshots.sql
0215_agentmail_usage_snapshots.sql
0216_agentmail_connection_region.sql
0217_managed_service_cost_budget_alerts.sql
0218_telnyx_voice_call_cost_receipts.sql
0219_managed_service_cost_budget_alert_delivery.sql
0220_managed_service_operation_quotes.sql
0221_managed_service_exact_prices_and_quote_binding.sql
0222_managed_telnyx_rate_agreements.sql
0223_managed_telnyx_call_reservation_lifecycle.sql
0224_sandbox_agentport_revoke_recovery.sql
0225_billing_dunning_outbox.sql
0226_marketplace_license_refund_cases.sql
0227_product_account_recovery_generation_and_email_outbox.sql
0228_kb_document_deletion_tombstones.sql
0229_agentport_sender_principal_refs.sql
0230_queue_health_observations.sql
0231_product_auth_email_provider_receipt.sql
0232_semantic_cache_cleanup_operations.sql
0233_dunning_notification_attempt_receipts.sql
0234_notification_delivery_outcomes.sql
0235_notification_delivery_channel_expansion.sql
0236_cost_alert_ambiguous_delivery_status.sql
0237_telnyx_voice_call_cost_control_hash.sql
0238_channel_attachment_extension_scope.sql
0239_telnyx_extension_call_installation_pin.sql
0240_extension_provider_revocation_outcomes.sql
0241_extension_provider_cleanup_generations.sql
0242_extension_provider_cleanup_operation_kinds.sql
0243_billing_purchase_price_snapshots.sql
0244_marketplace_purchase_price_snapshots.sql
0245_builder_password_reset_email_outbox.sql
0246_blueprint_export_idempotency.sql
0247_managed_service_cost_alert_email_opt_in.sql
0248_twilio_extension_call_history.sql
0249_project_main_runtime_budget_reservations.sql
0250_project_main_restart_recipes.sql
0251_marketplace_template_subscription_refunds.sql
0252_product_user_dunning_status_scope.sql
0253_telnyx_extension_call_settings_revision.sql
0254_twilio_extension_call_settings_revision.sql
0255_project_main_private_state_recovery.sql
0256_modal_sandbox_operation_journal.sql
0257_telnyx_extension_stream_sessions.sql
0258_telnyx_extension_voice_runtime.sql
0259_kb_archive_acl_source.sql
0260_telnyx_extension_voice_profile_pin.sql
0261_product_user_erasure_fence.sql
0262_userport_connector_expired_operation_index.sql
0263_knowledge_pdf_preview_lineage.sql
0264_knowledge_ingestion_idempotency.sql
0265_knowledge_publication_revisions.sql
0266_extension_installation_workflow_budgets.sql
0267_extension_resource_jobs.sql
0268_knowledge_publication_archive.sql
0269_knowledge_publication_audit_and_tombstones.sql
0270_knowledge_source_lineage.sql
0271_website_knowledge_source_grants.sql
0272_website_source_refresh_ledger.sql
0273_website_knowledge_path_policy.sql
0274_agentport_thread_assistant_routing.sql
0275_website_refresh_schedule_opt_in.sql
0276_knowledge_website_refresh_usage_outbox.sql
0277_knowledge_website_crawl_preview.sql
0278_space_member_invitations.sql
0279_space_business_role_review_ledger.sql
0280_space_invitation_business_roles.sql
0281_scheduled_service_billing_attribution.sql
0282_scheduled_job_service_grants.sql
0283_scheduled_job_outcome_reconciliation.sql
0284_kb_search_cache_freshness_generation.sql
0285_whatsapp_member_channel_access.sql
0286_whatsapp_member_contact_verification.sql
0287_whatsapp_member_route_selection.sql
0288_whatsapp_member_routing_mode.sql
0289_whatsapp_member_customer_test.sql
0290_project_main_runtime_image_profiles.sql
0291_managed_offerings_agreements_resources.sql
0292_managed_offering_testing_allowlist_and_telnyx_classification.sql
0293_agentport_organization_orgs_link.sql
0294_naelao_email_core.sql
0295_naelao_email_inbound.sql
0296_naelao_email_outbound.sql
0297_naelao_email_webhooks.sql
0298_naelao_email_webhook_inbox_scope.sql
0299_agentport_naelao_email_link.sql
0300_managed_naelao_email_tenants.sql
0301_managed_service_subscriptions.sql
0302_managed_service_offering_quotes.sql
0303_managed_service_reconciliation_findings.sql
0304_managed_service_composed_limits.sql
0305_managed_subscription_charges.sql
0306_naelao_email_inbox_pause_reason.sql
0307_agentport_outcome_receipts.sql
0308_managed_execution_approvals.sql
0309_usage_events_metadata.sql
0310_provider_event_dead_letters.sql
```

### Staging follow-up log 2 (2026-11-29, Workers Paid, owner-authorized staging only, live evidence)

- **Docker**: `dockerd` was not running; started it (Docker Engine 29.9.3, overlayfs). `node scripts/stage-agent-container-deps.mjs` staged esbuild 0.24.2 + `@esbuild/linux-x64`.
- **Cycle break**: `naelao-agents-staging` binds `ARTIFACT_WORKER` (missing script, code 10143) and `naelao-artifact-staging` binds agents DO classes `WorkspaceCoordinatorDO`/`ConcurrencyDO` (code 10061 against the 503 placeholder). Resolved by uploading a 503 placeholder named `naelao-artifact-staging` (scratchpad only, not in repo), then the real agents, then the real artifact.
- **agents deployed (staging)**: version `24bb493f-5904-47ac-a328-6e70813dbc1f`, container `DynamicSandboxDO` (Dockerfile.sandbox; image pushed or already present remotely), crons `0 * * * *` and `*/5 * * * *` attached, queue producers/consumers and 5 workflows attached. Replaces the placeholder.
- **artifact deployed (staging)**: version `825d3b85-6349-4808-9c47-f607ce3cdabb`.
- **Redeployed with crons attached**: billing `f7185e14-8fd0-479c-8142-9c120894f966` (3 crons), spaces `ae9a3add-b7bd-43b4-a9e2-c3690b2e0be6`, sandboxes `834532f1-3352-4014-95ee-f1e0a5775fd6`, workflows `369937ba-919b-4411-901a-652f273d553f` (each one cron). No deploy errors.
- **Secrets**: `PLATFORM_SECRET` set on agents and artifact (same value as other staging workers; values never printed). Still missing, owner-supplied: agents LLM path (`NAELAO_AIG_TOKEN` or `ANTHROPIC_API_KEY`; LLM calls fail honestly), `COHERE_API_KEY` (knowledge), `RESEND_API_KEY` (notifications), `LEMON_SQUEEZY_*` (billing), `CF_ACCOUNT_ID`/`CF_API_TOKEN` (workflows), `CF_ANALYTICS_API_TOKEN` (analytics), eval LLM credential (`CF_API_TOKEN`, `NAELAO_AIG_TOKEN` or `EVAL_LLM_KEY`). The operator's general Cloudflare API token was deliberately not copied into worker secrets (scope not authorized).
- **Smoke**: router `/health` 200. `/health/dependencies` 503 `checked:11 failed:2` (first call after deploy showed 3: one cold-start miss of the 2.5 s timeout; stable at 2 over repeated calls). `wrangler tail` while hitting the endpoint identified both: **analytics** returns 500 `Missing required secret: CF_ACCOUNT_ID` (`validateEnv` runs before `/health`; toml staging var is empty and `CF_ANALYTICS_API_TOKEN` is also unset) and **eval** returns 500 `Missing LLM credentials: set CF_API_TOKEN (AI Gateway), NAELAO_AIG_TOKEN, or EVAL_LLM_KEY`. The other nine (auth, spaces, knowledge, agents, credentials, billing, marketplace, portal-router, sandboxes) return 200 with the expected shape. Both remaining causes are credentials, not config; not fixed here. Resolution: provide the secrets above, then recheck.

### Production deploy log (2026-11-29, owner-authorized fresh-stack deploy, live evidence)

Same procedure as staging against `--env production`; no rollout flag enabled, no paid-provider key set, nothing deleted, staging untouched. Not deployed (not authorized): sweeper, synthetics, admin, assistant, threads, security-gateway, connectors.

- **Migrations**: `release_migrations.py --environment production --database-id 68b9a0a0-98b2-407c-8b67-56e28b20abbb --baseline infra/release/baselines/production.json --wrangler npx wrangler` applied 0001-0310; the ledger holds 310 rows ("verified through 0310_provider_event_dead_letters"). The first run failed closed at 0153 with only a wrangler proxy warning as the message (transient); it kept the lock, and a resume with `D1_MIGRATION_RESUME_OWNER=<execution id>` finished 0153-0310 (about 15 min per full pass, roughly 3 s per file).
- **Secrets** (new random 32-byte hex values, kept outside the repo): `PLATFORM_SECRET` on every deployed worker (same value), `JWT_SECRET` (router, auth), `CREDENTIAL_ENCRYPTION_KEY` (credentials), `AGENTPORT_JWT_SECRET` (agentport), `WEBHOOK_SIGNING_SECRET` (notifications), `NEMAIL_WEBHOOK_KEY` (email).
- **Workers deployed (`-production`)**: email, ws-gateway, analytics, portal-router, agentport (`agentport-api-production`), spaces, billing, credentials, notifications, knowledge, browser, mcp-hub, sandboxes, eval, marketplace, auth, provisioner, workflows, router, agents (real, Docker built `DynamicSandboxDO` image, crons `0 * * * *` and `*/5 * * * *`), artifact (real). Cycle handling: a 503 placeholder `naelao-agents-production` first, one in-order pass over the rest (spaces failed once with code 10143 on the missing billing binding, then succeeded on the second pass), a 503 placeholder `naelao-artifact-production`, the real agents, then the real artifact. Crons attached on spaces, billing, knowledge, sandboxes, auth, workflows, agents.
- **agentport route failed**: the script uploaded, but `agentport.naelao.com/*` (zone route) returned `A request to the Cloudflare API (/zones/ae37bec24563194f2efcec3ad8c0a346/workers/routes) failed: No access to the specified resource` (token lacks Workers Routes on the zone). Owner: add the route in the dashboard (Workers Routes) with a proxied DNS record, or attach `agentport.naelao.com` as a Workers Custom Domain for `agentport-api-production`. Other workers reach AgentPort by service binding, so nothing else is blocked.
- **Custom domains (Workers, via account API, worked)**: `api.naelao.com` -> `naelao-router-production`, `ws.naelao.com` -> `naelao-ws-gateway-production` (certificate issued; `/health` on api returns 200). The router `[[env.production.routes]]` block stays commented; the domains were attached through `PUT /accounts/{id}/workers/domains`. `workers_dev` on router/agents/sandboxes was not changed.
- **Pages**: `naelao-shell` (built with `NEXT_PUBLIC_API_URL=https://api.naelao.com`, `NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG=naelao`, `NEXT_PUBLIC_DASHBOARD_URL=https://dash.naelao.com`, `NEXT_PUBLIC_PRODUCT_SHELL_URL=https://app.naelao.com`, `NEXT_PUBLIC_WS_GATEWAY_URL=wss://ws.naelao.com`) and `naelao-dashboard` redeployed over the obsolete old site (`pnpm turbo run build --filter='@naelao/shell^...' --filter='@naelao/dashboard^...'`, then `next-on-pages`). Both answer 200 on `*.pages.dev`; `/api/naelao/v1/products/by-slug/naelao` through the shell proxy returns 200. Custom domains `app.naelao.com` and `dash.naelao.com` were added to the Pages projects via API and sit in `initializing`: the token cannot edit DNS. **Owner DNS records** (zone `naelao.com`, proxied): `CNAME app -> naelao-shell.pages.dev`, `CNAME dash -> naelao-dashboard.pages.dev`.
- **Default product**: owner account registered through `POST /v1/auth/register` (`owner@naelao.com`, no mailbox needed; credentials only in the scratchpad `production-owner.env`, not in the repo), then `CONFIRM_PRODUCTION=yes infra/scripts/seed_default_product.sh production owner@naelao.com naelao Naelao` seeded product `naelao`; `GET /v1/products/by-slug/naelao` returns 200. The owner should change the password and use a real address.
- **Smoke**: `https://api.naelao.com/health` 200 `{"status":"ok","env":"production"}`; `/health/dependencies` 503 `checked:11 failed:2`, the same two as staging (analytics needs `CF_ACCOUNT_ID` and `CF_ANALYTICS_API_TOKEN`; eval needs an LLM credential: `CF_API_TOKEN`, `NAELAO_AIG_TOKEN` or `EVAL_LLM_KEY`). Not diagnosed per worker in production beyond that match. `ws.naelao.com/health` answers 401 (auth required), which proves the route only.
- **Owner secrets still to add**: analytics `CF_ACCOUNT_ID` (var) and `CF_ANALYTICS_API_TOKEN`; eval LLM credential; workflows `CF_ACCOUNT_ID` and `CF_API_TOKEN`; agents `NAELAO_AIG_TOKEN` or `ANTHROPIC_API_KEY`; knowledge `COHERE_API_KEY`; notifications `RESEND_API_KEY`; billing `LEMON_SQUEEZY_*`. Rollout flags remain disabled.

### Transactional email via Cloudflare Email Service (2026-11-30)

- **Paths traced**: every transactional email (builder password reset and verification from `auth` outbox via `NOTIFICATIONS_WORKER` `/internal/notify`; approval notices, dunning, product end-user reset/verify, `business-email` prebuilts) reaches the single sender `sendEmailNow` in `workers/notifications/src/index.ts`. Other `RESEND_API_KEY` users are not transactional and unchanged: the `resend` virtual-CLI command in `workers/agents/src/script-engine/virtual-cli.ts` (user-supplied vault credential for agent scripts) and the `naelao-batch-*` GitHub workflows. `workers/email` and `agents` already use the `send_email` binding for agent inboxes.
- **Mechanism**: Workers `send_email` binding `EMAIL` (unrestricted, no `destination_address`) in `workers/notifications/wrangler.toml` (top level, staging, production), called as `env.EMAIL.send({from,to,replyTo,subject,text,html})` (new `src/email-provider.ts`; Email Service builds the MIME and Message-ID/Date). Vars `EMAIL_FROM="Naelao <no-reply@naelao.com>"`, `EMAIL_REPLY_TO="owner@naelao.com"`. Selection: binding present -> `cloudflare_email`; else `RESEND_API_KEY` -> `resend`; else sends fail with a logged 503 (no silent drop). Delivery ledger provider label is `cloudflare_email`. Logs carry only the error code or message id, never recipients, tokens or links. No new secret is needed.
- **Deployed**: `naelao-notifications-staging` version `5d3537f3-a772-4466-8e9c-fef4281a84d6`; `naelao-notifications-production` version `f92d59c5-24dd-4990-b383-883be4dba5f8`.
- **Live test (production)**: `POST https://api.naelao.com/v1/auth/request-password-reset` for `owner@naelao.com`; `wrangler tail naelao-notifications-production` showed `cloudflare email accepted ... message_id=<...@naelao.com>`, outcome ok, no exceptions. This proves Email Service accepted the message; inbox arrival at the owner's Gmail is [UNVERIFIED-LIVE] until the owner confirms. Staging builder account (`@naelao-staging.test`) is not deliverable, so it was not used.
- **Tests**: `workers/notifications` vitest 65 pass (provider selection, message building, failure handling, ledger); wrangler vars/binding parity pass; resource map regenerated. Pre-existing failures unchanged: 11 in `tests/unit/notifications-internal-notify.test.ts` and `channel-outbound-delivery.test.ts`, and `validate_environment_resources.py` missing staging existence receipts.

### End-user Space, Knowledge, Bots and chat fixes (2026-11-30, owner-authorized staging+production, live evidence)

- **Space stuck in `error`** (cascade behind Knowledge/Bots/chat 403): provisioner step 5c POSTs `/spaces/:id/members` before activation, but the Spaces route required `status='active'`, so every new Space rolled back with `tenant_suspended` and `agent/run` then 403'd (`isActiveTenantSpace`). POST is now accepted while `provisioning`. Existing production Spaces already in `error` (for example the owner's first "Test") stay in `error`; create a new Space (no data deleted).
- **Project Bots**: router allowlist lacked `project-steward/reviews` (401 Malformed JWT) and the Spaces review route did not pass the steward service identity SpaceDO requires (503). Both fixed. Approvals badge: agents session-ownership middleware 404'd the space-wide `sessions/inbox/approvals` path; owner/admin now pass.
- **Chat**: `agent_task_workflow_build_pin_required` (agents needs `WORKFLOW_BUILD_ID` = sha256 of the deployed bundle); deploy agents only with `infra/scripts/deploy-agents.sh <env>`, which bundles, hashes and deploys with `--var`. Stream tickets minted for product end users stored a bare tenant id that `/internal/stream-tickets/consume` rejects (401); now JSON with generation.
- **Remaining blocker (billing, owner decision)**: the product tenant org (`owner@naelao.com`) is plan `free`, so `agent/run` gets `inference_budget_cap_reached` (billing reserve 402: estimated tokens use serialized prompt bytes against the free 20K/day cap) and `/stream` 500s with `Feature 'sse_streaming' not available on free plan`. An operator plan change for that org (`orgs.plan_tier`) or `allow_quota_overage` is required; not applied here.
- Deployed: spaces, router, agents (staging and production).

### OpenRouter platform payer, BYOK toggle and live verification (2026-11-30, owner-authorized, live evidence)

- **Decision (owner, option A + toggle)**: a plan's curated OpenRouter models (its own ten or any lower plan's ten, so the free default GLM 5.3 Flash stays included on every plan) run on the agents `OPENROUTER_API_KEY`; models outside them need the Space's own key; the Space setting "Use my own OpenRouter key (BYOK)" (`productConfig.modelConfig.useOwnOpenRouterKey`, default off, `PATCH /spaces/:id/model-config {use_own_openrouter_key}`, no migration) forces every OpenRouter call to the Space key and refuses with `byok_toggle_requires_key` when there is none. Pure rule: `resolveOpenRouterPayer` in billing-core; admission in agents `validateDynamicOpenRouterPlannerModel`, which tags the capability evidence with `payer`/`payerPlan`; the Agent DO honours a platform claim only for a plan-catalog model with the key configured.
- **Metering**: platform runs reserve estimated tokens against the org plan quota before the call (402 gives `inference_budget_cap_reached`; `allow_quota_overage` is honoured by the existing billing admission) and settle actual tokens at the snapshot cheapest-endpoint price (rate card `openrouter-plan-catalog:2026-11-30`, 1.15 margin, 100 credits per USD, min 1). BYOK runs hold nothing and record `llm_tokens_byok` with `payer_kind=unknown`, `decision=not_billable` (ledger-only; billing no longer forwards `not_billable` rows to subscription metering).
- **Whose plan**: the Space's owning organization (`orgs.plan_tier`), which for product end users is the product org (`naelao`, enterprise), not a per-end-user plan. The end user's catalog therefore shows the enterprise ten; the free default is still platform-paid because lower-tier models stay included.
- **Fixes found live**: `GatewayReasoner` called the bare global fetch with itself as receiver ("Illegal invocation" on every real provider call); the AI Gateway is authenticated and no environment has `NAELAO_AIG_TOKEN`, so the compat call returned 401 (2009): with no gateway token OpenRouter is now called directly with the platform or Space key; `/v1/models/catalog` was unreachable for product end users (router "Malformed JWT"), now also at `/v1/spaces/:id/models/catalog`.
- **Deployed**: staging billing `06c8b639`, spaces `34248371`, router `3f8deb32`, agents `59d266e6` (via `deploy-agents.sh staging`), shell Pages `naelao-shell-staging`; production billing `317f7e5d`, spaces `9a3ac3a0`, router `812562c8`, agents `cbf83d3a` (via `deploy-agents.sh production`), shell Pages `naelao-shell`. No wrangler TOML change.
- **Live results**: staging throwaway `qa+<ts>@naelao.com`, created a Space, "hi" with the GLM 5.3 Flash default (no explicit model): assistant replied; `usage_events` `llm_tokens` 9677 tokens, 1 credit, `plan_quota`/`charged`, rate card `openrouter-plan-catalog:2026-11-30`. Toggle ON without a key returned 409 `byok_toggle_requires_key`. Production: same with one tiny message through the API and one through the shell: reply received, `llm_tokens` 9634 tokens, 1 credit, `plan_quota`/`charged`. BYOK with a real key was not exercised live (no key available); BYOK is covered by local tests only.
