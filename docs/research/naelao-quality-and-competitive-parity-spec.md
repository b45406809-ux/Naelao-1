# Naelao quality, reliability, competitive parity and usage/billing monitoring — implementation spec v2

**Status** — Planning spec, not implemented. v2 supersedes v1 (`317a169e`). Baseline:
`origin/Mcbt5s-Backup-2` at `fd0c6579`, 2026-11-30. Written for an implementing agent (Codex,
GPT-6 Luna) working one task at a time. Every task below has inputs, exact steps, files, outputs,
and an exit test. Do not start a task until its "Depends on" tasks have pushed checkpoints.

**Ground rules for the implementer**

- Follow root `AGENTS.md` (identical to `CLAUDE.md`). Commit small verified slices; push with
  `git push origin HEAD:refs/heads/Mcbt5s-Backup-2` after the ancestor check. Never force-push.
- Production deploys, flag enablement, paid purchases, outward messages and destructive remote
  migrations need owner authorization **per action**. This spec authorizes none of them.
- All LLM calls in tests use the AGENTS.md *Test model*: `openrouter/z-ai/glm-5.3-flash` with
  `OPENROUTER_CHEAPEST_PROVIDER_ROUTING`, tiny prompts, and only behind the NQA02 spend gate.
- Label every piece of evidence `mock`, `local`, `staging-live` or `production-live`. Never upgrade
  a label without a reproducible run.
- When a fix touches a worker, run that worker's `tsc --noEmit` and vitest. Known pre-existing
  failures (do not "fix" by skipping; do not count as regressions) are listed in §12.

---

## 1. Why v2

v1 described the loop correctly but left the implementer to discover the surface. In one launch
day (2026-11-29/30) we found **18 production defects** by hand that a proper audit would have
caught (§3). Almost all share four root patterns:

| Pattern | Examples from §3 | Audit mechanism that catches it |
|---|---|---|
| **Contract drift between layers** (path, field, id shape) | dashboard calling `/auth/*` instead of `/v1/auth/*`; stream ticket stored a bare tenant id; outbox passed product id as `space_id` | NQA03 route/contract inventory + NQA05 cross-layer contract tests |
| **Lifecycle/state-machine gaps** | owner-member insert rejected while Space `provisioning` → every Space ended `error` | NQA06 state-machine model + transition tests |
| **Environment/config drift** | `NAELAO_DASHBOARD_TENANT_ID` unset → dashboard locked; empty plain var blocking a secret; `WORKFLOW_BUILD_ID` unpinned; AI Gateway token unset | NQA04 config/secret/binding audit + deploy preflight |
| **Silent failure paths** | reset email "sent" but refused; transcription returned noise; Bots page swallowed a 401 | NQA07 failure-visibility rules + synthetic probes |

v2 therefore adds: a defect register seeded with real failures; a complete surface inventory
(every route, page, worker, queue, cron, binding, secret, flag); contract tests per boundary; a
state-machine audit; a config-drift audit and deploy preflight; observability and synthetic
monitors; security/tenancy, billing, email, voice, mobile, accessibility and performance
sub-audits; chaos/fault injection; a far richer competitor matrix; and a 20-task execution plan.

---

## 2. Goals and non-goals

**Goals**

1. Every user-reachable journey on `app.naelao.com`, `dash.naelao.com`, `naelao.com` and the public
   API works, or fails with a correct, actionable message — on desktop and on 360 px mobile.
2. No failure is silent: each error reaches the user (if user-caused) or an operator signal
   (if system-caused) with a correlation ID.
3. Cross-layer contracts are machine-checked so the §1 patterns cannot recur.
4. Configuration, secrets, bindings and flags are declared, checked before deploy, and identical
   in shape across staging and production.
5. A capability matrix vs **Grok Bot, Hermes Agent, OpenClaw** (plus reference rows for
   Claude Code / ChatGPT agent mode where useful) with evidence per row, and a frozen benchmark.
6. All live model spend is bounded by a shared, verified stop gate.

**Non-goals**

- No new product features except where a parity row is marked `missing` **and** the owner
  schedules it (NQA19). The audit records gaps; it does not build competitors' features.
- No architecture rewrites. Fixes are minimal and local to the first failing boundary.
- No production data inspection beyond aggregate counts and the owner's own test tenants.

---

## 3. Seed defect register (found 2026-11-29/30, all fixed unless noted)

Each becomes a **regression case** in NQA05/NQA06 so it can never silently return. IDs are stable.

| ID | Surface | Symptom | Root cause (first failing boundary) | Fix commit | Regression to add |
|---|---|---|---|---|---|
| D-001 | Dashboard | Every login/reset/billing call "Route not found" | `apps/dashboard/src/lib/api.ts` bare paths, router only serves `/v1/*` | `bc32a0ba` | Contract test: every dashboard `apiFetch` path resolves to a router route |
| D-002 | Dashboard | "Naelao team access required" for owner | `NAELAO_DASHBOARD_TENANT_ID` unset on spaces | secret set | Deploy preflight: required secrets per env |
| D-003 | Shell | Stuck "Opening your Spaces…" | single-product mode pathname lacks `/p/<slug>` prefix | `51ea846f` | Layout test under both URL modes |
| D-004 | Shell | Silent redirect to Spaces with no explanation | missing UX | `4cee6443` | Browser case |
| D-005 | Spaces | Every new Space ends `error` | owner-member insert required `status='active'` during `provisioning` | `7735bb44` | State-machine transition test |
| D-006 | Router | Bots page 401 "Malformed JWT" | `project-steward/reviews` missing from router allowlist | `7735bb44` | Route inventory diff test |
| D-007 | Spaces→SpaceDO | Bots 503 | steward service identity not forwarded | `7735bb44` | Internal-auth contract test |
| D-008 | Agents | Chat `agent_task_workflow_build_pin_required` | `WORKFLOW_BUILD_ID` not set at deploy | `deploy-agents.sh` | Preflight: deploy script is the only agents deploy path |
| D-009 | Spaces/Agents | Stream 401 | stream ticket stored bare tenant id, consumer expects `{tenant_id, security_generation}` | `7735bb44` | Producer/consumer schema test |
| D-010 | Billing | Owner org on `free` blocked all chat | plan not provisioned for house org | data fix | Bootstrap check: product org plan |
| D-011 | Agents | Every provider call "Illegal invocation" | `GatewayReasoner` called global `fetch` unbound | `4f8ebccc` | Unit test with real `fetch` binding semantics |
| D-012 | Agents | Gateway 401 code 2009 | `NAELAO_AIG_TOKEN` unset, no direct fallback | `4f8ebccc` | Preflight + fallback test |
| D-013 | Router | Model catalog "Malformed JWT" for end users | route registered under builder-only auth | `4f8ebccc` | Route-by-principal matrix test |
| D-014 | Notifications | Verification/reset emails never sent | outbox passed product id as `space_id`; notify rejects unknown space | `c6dd9963` | Contract test + delivery-ledger alert |
| D-015 | Notifications | No email at all (pre-switch) | Resend key absent, no provider | `b4a3a495` | Preflight: an email provider must be bound |
| D-016 | Agents (voice) | Mic transcribes noise | WebM/Opus bytes sent to Workers AI whisper as raw array | `36096d74` | Codec fixture tests per mime |
| D-017 | Shell (voice) | Mic dead on iOS/Safari | `MediaRecorder` mimeType `audio/webm` unsupported | `36096d74` | Browser matrix case (WebKit) |
| D-018 | Analytics/Workflows | Health 500 | `CF_ACCOUNT_ID` / tokens missing; empty plain var blocked secret | `1041dabe`, `6ddfbb0c` | Preflight: no `""` placeholder vars for secret names |
| D-019 | Agentport | `agentport.naelao.com` 522 | CNAME to `workers_dev=false` worker | custom domain | DNS/route preflight |
| D-020 | Shell | Workspace page "Couldn't load" on staging | shell built without `NEXT_PUBLIC_API_URL` | rebuild | Build preflight: required `NEXT_PUBLIC_*` per env |
| D-021 | Production | 10 stale outbox rows stuck 409 | historical D-014 failures, no reconcile | **open** | Outbox reconcile job + operator view |
| D-022 | Production | Old Spaces left in `error` | historical D-005 | **open** | Recovery path (`d451c59c` partial) verified for pre-existing rows |
| D-023 | Router | Unused unauthenticated `/api/voice/transcribe` | leftover | **open** | Route inventory: unauthenticated routes must be allow-listed |
| D-024 | Agents (voice) | Whisper timeout + Qwen success leaves unreconciled first call | design gap | **open** | Reconcile unknown STT dispatch |
| D-025 | Billing | Platform cost uses 2026-11-30 snapshot prices | design gap | **open** | Drift monitor vs OpenRouter generation cost |

Register format (machine-readable, `docs/quality/defects.jsonl`, one object per line):
`{id, surface, journey_ids[], symptom, root_cause, boundary, class, severity, status, fix_commits[], regression_test, evidence[{label, ref}], opened, closed}`.
`class` ∈ `bug | missing_feature | config | entitlement | deploy_drift | provider | ux | unknown`.
`severity` ∈ `S0 data/tenant/billing integrity | S1 blocks getting started | S2 blocks a journey | S3 degraded | S4 cosmetic`.

---

## 4. Surface inventory (what "everything" means)

NQA03 must produce these inventories as generated files under `docs/quality/inventory/` and keep
them current with a script (`infra/scripts/quality-inventory.mjs`). Hand-written lists rot.

### 4.1 Frontends and pages

| App | Host | Pages to cover (from source at baseline) |
|---|---|---|
| Launch (`apps/launch`) | `naelao.com`, `www` | hero, 3 recorded demos (support triage, market report, lead research), waitlist tiers, terms, contact |
| Shell (`apps/shell`) | `app.naelao.com` (single-product mode `/` ≡ `/p/naelao`) | `login`, `signup`, `verify-email`, `accept-invitation`, `dashboard`, `new`, `sessions`, `sessions/:id`, `threads`, `projects`, `projects/:id`, `projects/all`, `agents`, `bots`, `approvals`, `knowledge`, `connectors`, `extensions`, `plugins`, `workflows`, `notifications`, `analytics`, `settings`, `spaces` (+ create, template activation, setup draft, installations lifecycle, workspace cleanup, shared-extension import/install, model benchmarks, "Show more models", STT picker) |
| Dashboard (`apps/dashboard`) | `dash.naelao.com` | `login`, `reset-password`, `dashboard`, `api-keys`, `notifications`, `settings`, `templates`, `spaces`, `spaces/:id` + `activity`, `connectors`, `credentials`, `eval`, `kb`, `sessions`, `webhooks` |
| Portal, Marketplace-web, Widget, Launchpad, ui-sdk-poc | not deployed to production | inventory only; mark `out of scope until deployed` |

For each page record: route, required principal (anonymous / end user / builder owner|admin|member /
team API key), required plan, required flags, API calls made (method + path), loading, empty,
error and forbidden states, and mobile layout status.

### 4.2 Workers, bindings, queues, crons

Generate from every `workers/*/wrangler.toml` per env (`top-level`, `staging`, `production`):
script name, routes/custom domains, `workers_dev`, service bindings (caller → callee), DO classes
and migration tags, D1/KV/R2/Vectorize/queues (producer and consumer), `send_email`, containers,
crons, vars and **declared** secrets. Then diff against the live account
(`wrangler deployments list`, `wrangler secret list --env`, Cloudflare API for routes/domains)
and record drift. Deployed at baseline: email, ws-gateway, analytics, portal-router, agentport,
spaces, billing, credentials, notifications, knowledge, browser, mcp-hub, sandboxes, eval,
marketplace, auth, provisioner, workflows, router, agents, artifact. Not deployed: sweeper,
synthetics, admin, assistant, threads, security-gateway, connector-gumroad, connector-whop.

### 4.3 API routes

Generate the full route table from Hono registrations (router, spaces, agents, auth, billing,
notifications, knowledge, agentport, email): method, path, auth middleware chain, principal
types accepted, rate-limit key, upstream worker, and whether it is reachable from the public
router. Output `routes.json`. This is the input to contract tests (NQA05) and to the
unauthenticated-route allowlist (D-023).

### 4.4 Data stores and state machines

List every D1 table with a `status`/`state` column, every DO with lifecycle state, and every
outbox (`*_outbox`, delivery ledgers). For each: allowed states, allowed transitions, who
triggers each, and the reconciler for stuck states. Known starting set: Space (`provisioning →
active | error → recovering → active`), Project, thread/session, run/task (goal DAG), approval,
provisioning outbox, erasure outbox, product-auth-email outbox, builder password-reset outbox,
notification delivery attempts, billing reservations (reserved → settled | released | unknown),
STT/LLM usage holds, template installation lifecycle, workspace cleanup.

### 4.5 Configuration

Per worker per env: vars (with value class `public` / `id` / `url`), secrets (names only),
flags (all `*_ENABLED`), and the frontends' `NEXT_PUBLIC_*` build vars. Mark each `required`,
`optional`, `feature-gated(flag)`. Source of truth becomes `infra/environment/required-config.json`
(new) consumed by the deploy preflight (NQA04).

### 4.6 External dependencies

OpenRouter (chat, STT), Cloudflare Workers AI, AI Gateway, Cloudflare Email Service (binding and
SMTP), Email Routing, Whop (checkout, webhooks), Lemon Squeezy (dormant), Cohere (knowledge),
Telnyx/WhatsApp/Slack/Discord channels, browser rendering, containers. For each: credential
location, failure modes, timeout, retry policy, idempotency, and the user-visible message on failure.

---

## 5. Journey catalogue (acceptance cases)

Each journey has an ID, steps, assertions, and probes (negative/edge cases). Every journey is run
in: desktop Chromium, mobile Chromium 360×780, mobile WebKit 390×844 (iOS proxy), and tablet 768.
Roles: anonymous, new end user (unverified), verified end user, Space owner, Space member,
builder owner (dash), team API key. Plans: free, growth, business, enterprise (via test orgs —
never mutate the real `naelao` org; create `qa-*` orgs).

### J1 Onboarding and identity
- J1.1 Sign up → auto verification email sent (ledger row `provider_accepted`) → verify link → banner gone.
- J1.2 Unverified user: banner → Resend → second email; rate-limit after N; verified user resend sends nothing.
- J1.3 Login, logout, reload, token expiry, refresh; wrong password message; locked/rate-limited message.
- J1.4 Forgot password (shell end user and dash builder): email arrives, link works once, expired link message, used link message.
- J1.5 Invitation: invite member → email → accept on mobile → correct role.
- J1.6 WhatsApp sign-in tab: either works end-to-end or is hidden when not configured (no dead control).
- Probes: duplicate signup, email case-folding, unicode names, very long inputs, CSRF/CORS from a foreign origin, cookie scope across `app.`/`dash.`.

### J2 Space and Project lifecycle
- J2.1 No Spaces → any nav item → "Create your first Space" dialog → create → provisioning visible → active.
- J2.2 Provisioning failure injection (fake provisioner error) → Space `error` → retry with saved intent → active; missing intent → clear message.
- J2.3 Switch Spaces during an in-flight request; active Space persisted across reload and devices.
- J2.4 Create from template: runtime profile, STT default and model defaults applied; plan-denied fallbacks reported in `decisions`.
- J2.5 Project create/archive/cleanup; single Tier 6 allocation reused across branches; cleanup status.
- J2.6 Delete/leave Space; data no longer reachable; erasure outbox drains.
- Probes: double-submit create, two tabs creating, provisioning queue redelivery, Space name collisions.

### J3 Conversation
- J3.1 New Session, send, stream tokens, stop, regenerate, edit-and-resend.
- J3.2 Network drop mid-stream → reconnect/resume without duplicate assistant message.
- J3.3 Model picker: plan's 10, DEFAULT badge, "Show more models" search, plan-gated selection shows reason + `upgrade_to`; BYOK toggle on without key → 409 prompt; with key → no credit charge.
- J3.4 Planner effort (Low/…); "Talk to planner" phone icon; planner reply path.
- J3.5 Attachments: image, PDF (scanned → OCR via Project runtime), audio, oversized, wrong type.
- J3.6 Context meter and Compact; long conversation past window.
- Probes: 429 from provider, provider 5xx, cap reached (`inference_budget_cap_reached` message), empty response, tool-call loop limit.

### J4 Voice
- J4.1 Mic on desktop Chrome, Firefox, Safari, iOS Safari, Android Chrome: permission prompt, denied permission message, record, stop, transcript inserted.
- J4.2 Default `openai/whisper-large-v3-turbo`; forced 5xx → Qwen3 fallback with `fell_back_from`; both fail → hold released, message shown.
- J4.3 Limits: hour/day/week caps per plan → `stt_quota_exceeded` copy; enterprise/overage exempt; BYOK unmetered.
- J4.4 Accuracy: WER on a fixed 20-clip synthetic corpus (EN plus 2 other languages, accents, noise levels) per model (see §8.4).
- J4.5 Space STT picker; template `stt.defaultModel` and plan fallback.

### J5 Work and orchestration
- J5.1 Fixture repo: triage issue → edit → run tests in DynamicSandbox → checked publication via WorkspaceCoordinatorDO.
- J5.2 Goal DAG with parallel workers; isolation between workers; fixer escalation; approval gate mid-run; pause/resume/stop.
- J5.3 Container cold start, eviction, interrupted runtime recovery, snapshot restore (flag-gated → record `blocked(flag)`).
- J5.4 Template runtime image applied (flag-gated).
- Probes: duplicate queue delivery, lost ack, stale generation write rejected, concurrent writers.

### J6 Memory, Knowledge, skills
- J6.1 Upload doc → indexed → cited answer; delete doc → no longer retrievable (all search paths).
- J6.2 Preference memory across sessions; correct; delete.
- J6.3 Project boundary: Project A data not visible in Project B or another Space.
- J6.4 Skill learned/versioned, reused on held-out task, rolled back.
- Metrics: Recall@5, citation correctness on `tests/eval-datasets/knowledge-retrieval-v1.jsonl`.

### J7 Tools, integrations, automation
- J7.1 Connectors connect/use/revoke (disposable accounts); MCP hub add server; extensions/plugins install/uninstall.
- J7.2 Workflows: schedule → run → deliver; webhook in → task → delivery out; quiet hours; retries; provider outage.
- J7.3 Channels: email inbox (Naelao Email), WhatsApp, Slack, Discord — reachability and setup burden; mark `blocked(credential)` where needed.
- J7.4 Browser tool with handoff.

### J8 Billing and plans
- J8.1 Platform-paid chat and STT: reservation before call, settlement after, `usage_events` rows, payer attribution.
- J8.2 Plan caps and `allow_quota_overage`; cap message copy; recovery after window.
- J8.3 Whop checkout → webhook → plan change → entitlements reflect (test mode only).
- J8.4 Drift: recorded cost vs OpenRouter generation cost within tolerance (D-025).
- Probes: concurrent last-credit claims, webhook replay, refund, downgrade with resources over new limits.

### J9 Builder dashboard (dash)
- J9.1 Login, team access, API keys create/revoke, templates create/export (runtime + STT fields), spaces drill-down pages each load with real data and empty state.
- J9.2 Non-team builder gets the correct forbidden copy.

### J10 Launch site
- J10.1 All three demos replay without console errors; waitlist buttons link to real Whop checkouts (blocked until owner provides links); terms render; contact mailto correct; Lighthouse ≥ 90 mobile.

### J11 Operations
- J11.1 `/health` and `/health/dependencies` = 11/11 on both envs; per-dependency detail available to operators (today only counts — gap).
- J11.2 Export and deletion with synthetic data; support diagnostics with correlation ID.
- J11.3 Version skew: shell N with API N-1 and N+1 behaves.

---

## 6. Cross-cutting audits

### 6.1 Contract tests (stops pattern 1)
For each boundary in §4.3 add a test that imports **both** sides' types or schemas:
dashboard/shell `apiFetch` paths ↔ `routes.json`; outbox producers ↔ consumer handlers
(notifications `/internal/notify`, stream tickets, provisioning queue, events queue);
internal HMAC/identity headers ↔ verifiers. Prefer shared zod schemas in `packages/types`
where a boundary lacks one. A path or field rename must fail CI.

### 6.2 State-machine audit (pattern 2)
For each machine in §4.4: encode allowed transitions as data; add property tests that apply
random event sequences (including redelivery and out-of-order) and assert invariants (no stuck
state without a reconciler; terminal states terminal; owner always present on active Space).

### 6.3 Config and deploy preflight (pattern 3)
`infra/scripts/deploy-preflight.mjs --env <env> [--worker <name>]`, run by every deploy script
and CI job:
- required vars present and non-empty; no secret name also declared as a var (D-018);
- required secrets present (`wrangler secret list`), required bindings resolvable, callee
  scripts exist (catches agents↔artifact cycle with a documented placeholder procedure);
- frontend builds have every required `NEXT_PUBLIC_*` for the env (D-020);
- agents deploys only via `infra/scripts/deploy-agents.sh` (D-008);
- house product org exists with intended plan (D-010); `NAELAO_DASHBOARD_TENANT_ID` matches it (D-002);
- an email provider is bound (D-015); custom domains/routes resolve (D-019).
Output a table; non-zero exit blocks the deploy.

### 6.4 Failure visibility (pattern 4)
Rules, enforced by lint/test where possible:
- Every catch that converts an error into UI copy must log the correlation ID and error code.
- No "success" copy for an action whose effect is asynchronous unless the UI also exposes the
  eventual outcome (e.g. reset email: ledger state visible to operators).
- Outbox rows past N attempts or in terminal failure raise an operator signal (D-021).
- Router `/health/dependencies` gains an authenticated operator detail view naming failing deps.

### 6.5 Observability
Structured logs with `request_id` propagated shell → router → workers → DOs → queues; Workers
Logs/observability enabled in `wrangler.toml` (none have it at baseline); dashboards for error
rate per route, p50/p95 latency, provider errors by model, outbox backlog, spend. Synthetic
monitors (the `synthetics` worker, currently undeployed — owner decision; cron budget now fine
on Workers Paid) running J1.3, J3.1 (GLM Flash, gated), J1.4 email ledger check every 15 min.

### 6.6 Security and tenancy
Run and extend `tests/isolation/tenant-isolation.test.ts` and `tests/plan/03-tenancy`,
`04-authorization`: cross-tenant read/write attempts on every route in `routes.json` by every
principal type; IDOR on Space/Project/thread/doc ids; JWT tamper/expiry/alg confusion; CORS
allowlist per env; rate limits on auth routes; secrets never in logs or artifacts; unauthenticated
route allowlist (D-023); email header injection; SSRF in browser/connector tools; container egress
policy.

### 6.7 Billing correctness
Ledger invariants: every billable dispatch has exactly one reservation and one terminal outcome;
no dispatch after cap; settled ≤ reserved + tolerance; BYOK never charged; payer recorded.
Property test with concurrent claims. Reconcile job comparing OpenRouter generation receipts
with ledger daily (D-025).

### 6.8 Email deliverability
SPF/DKIM/DMARC records for `naelao.com` and `email.naelao.com`; seed-inbox test (Gmail via the
owner's catch-all, one message per run max); bounce/complaint handling; templates render in
light/dark and plain text; links point at the right host per env.

### 6.9 Mobile, accessibility, i18n
Viewports from §5; no horizontal scroll; tap targets ≥ 44 px; focus order; axe-core zero
serious/critical per page; screen-reader labels on icon buttons (mic, planner); reduced motion;
dark mode. i18n: record current state (preferred-language test is a known failure) — scope only.

### 6.10 Performance
Budgets: shell first load JS, LCP < 2.5 s on mobile 4G profile, time to first token p50/p95,
API p95 per route, container cold start. Use `tests/load/platform-health.js` (k6) at low rate on
staging only.

### 6.11 Chaos / fault injection
Fake-provider and fault-injection harness (`packages/testing`): provider 429/5xx/timeout/partial
stream, queue redelivery, DO eviction mid-run, D1 busy, KV stale, email provider rejection,
container OOM. Each maps to an expected user message and an expected ledger state.

### 6.12 Usage and billing monitoring (pricing intelligence)

Purpose: know exactly what each tenant, plan, feature and model costs Naelao and what it earns,
so prices, plan caps and credit rates are set from data. Inputs already exist: `usage_events`
(llm_tokens, llm_tokens_byok, stt_seconds, container time, provider meters), billing reservations,
OpenRouter generation receipts, Cloudflare account analytics (Workers requests/CPU, D1, R2, KV,
Queues, containers, Email Service), Whop payments.

**Metrics (all per tenant, plan, Space, Project, feature, model/provider, payer; hourly → daily → monthly rollups):**
- Volume: active users/Spaces/Projects; sessions, messages, runs, tool calls, STT seconds, container
  minutes, emails sent, storage GB, knowledge docs/vectors.
- Cost to Naelao (COGS): OpenRouter USD from generation receipts (not snapshot prices); Cloudflare
  allocated cost (Workers requests + CPU ms, D1 rows read/written, R2 GB-month + ops, KV ops,
  Queues ops, container vCPU/memory-seconds, Email Service sends, Vectorize queries) using a
  versioned price table `packages/billing-core/src/cloudflare-cost-table.ts` with source + date;
  fixed costs (domain, Workers Paid) amortized.
- Revenue: Whop payments, plan MRR, credit top-ups, refunds, chargebacks, fees (Whop 2.7%+$0.30,
  intl 1.5%, payout 5%+$1 as documented by owner; mark unverified until reconciled with a statement).
- Margin: revenue − COGS per tenant and per plan; cost per verified task success; cost per active user.
- Quality/limits: cap hits per limit type (LLM daily, STT hour/day/week, concurrency, containers),
  overage usage, BYOK share, model mix, fallback rate (Whisper→Qwen), provider error rate.
- Drift: ledger-recorded cost vs receipt cost (D-025), credits charged vs COGS per model.

**Storage and pipeline:** a daily `usage_rollups` table (D1) plus Analytics Engine events for
high-volume counters; a reconcile job (cron) pulling OpenRouter generation costs and Cloudflare
GraphQL analytics (Account Analytics: Read token already on analytics/workflows) into rollups;
idempotent by (date, source, key). Raw customer content is never stored.

**Surfaces:**
- Operator dashboard page on `dash.naelao.com` (team-only): MRR, COGS, margin by plan and tenant,
  top cost drivers, model mix, cap hits, drift, forecast to month end, export CSV.
- Customer-facing usage page per Space/org: usage vs plan limits by window, credits used, BYOK vs
  platform, top consumers; matches the numbers the operator sees.
- Alerts (operator email via Email Service): daily spend > threshold, a tenant > X% of daily COGS,
  negative-margin tenant for 3 days, drift > 10%, provider error spike, OpenRouter key balance low.

**Pricing simulator:** script `infra/scripts/pricing-simulate.mjs` that replays the last 30 days
of rollups against candidate plan definitions (price, included credits, caps, overage rate,
credit conversion) and outputs revenue, COGS, margin and how many tenants hit caps per candidate.
This is how plan prices and the credit rate get decided; results go to `docs/quality/pricing/`.

**Exit checks:** rollups reproduce raw `usage_events` totals exactly for a test day; COGS for a
synthetic tenant matches provider receipts within 2%; customer and operator views agree; alerts
fire in a fault-injection test; simulator reproduces current plan revenue for a known month.

---

## 7. Competitive parity

### 7.1 Inventory method (unchanged from v1, made concrete)
Pin version/commit and retrieval date for each comparator. Sources:
Grok Bot — x.ai launch post and docs; Hermes Agent — `NousResearch/hermes-agent` repo and
docs; OpenClaw — docs.openclaw.ai (features, tools) and repo. Tag rows `first-party`,
`official-plugin`, `third-party`. Evidence levels: `documented`, `observed-public`,
`executed-local`, `executed-live`. Never mark parity from `documented` alone.

### 7.2 Seed capability matrix (expand in NQA16)
Row format: `id | outcome | Grok Bot | Hermes | OpenClaw | Naelao entry point | Naelao status | evidence | next action`.

| ID | Outcome | Naelao entry point | Initial Naelao status |
|---|---|---|---|
| C-01 | Persistent assistant with its own computer | Space + DynamicSandbox per Project | partial (container live, runtime UX unverified) |
| C-02 | Long jobs with approvals mid-run | goal DAG + approvals page | unverified |
| C-03 | Teams of agents / parallel workers | goal DAG, sub-planners, redundancy groups | unverified live |
| C-04 | Memory across sessions with recall | memory + knowledge | unverified |
| C-05 | Skills learned and reused | skill library, skill-health | unverified |
| C-06 | Scheduled delivery (cron) | workflows | unverified live |
| C-07 | Webhooks in/out | webhooks + connectors | unverified |
| C-08 | Messaging channels (WhatsApp, Slack, Discord, email, Telegram) | AgentPort + channels | partial; Telegram missing? verify |
| C-09 | MCP servers | mcp-hub | unverified |
| C-10 | Browser use with human handoff | browser worker | unverified |
| C-11 | CLI | `packages/agentport-cli` / sdk | partial |
| C-12 | Self-hosting / BYO infrastructure | tunnel computers, Agent37 via AgentPort | partial |
| C-13 | Paired desktop/mobile nodes | tunnel + mobile web | partial (no native app) |
| C-14 | Voice input | STT dictation | **verified staging-live** |
| C-15 | Voice conversation (realtime) | owner-voice-agent | unverified |
| C-16 | Plugin/extension ecosystem | extensions, plugins, marketplace | partial (marketplace undeployed) |
| C-17 | Inbox-to-app workflows | Naelao Email + workflows | unverified |
| C-18 | Model choice / BYOK | plan catalog + BYOK toggle | **verified live (platform path)**; BYOK mock only |
| C-19 | Offline/local models | — | missing (decide scope) |
| C-20 | Team collaboration / roles | Space members, roles | unverified |
| C-21 | Cost transparency per task | Stats panel, usage | partial |
| C-22 | Setup time to first useful result | onboarding | measure |

### 7.3 Benchmark protocol
Keep v1 §4 (controlled comparison, model control, scoring, reporting, release criteria) as is,
with these additions: corpus lives in `tests/eval-datasets/parity-v1.jsonl` (task id, journey ids,
capability ids, fixture, assertions, budget); 12 smoke tasks first, then ≥ 30 tasks × 3 fresh runs
per platform; holdout of ≥ 20% never used for tuning; per-task setup-time measurement with a
stopwatch protocol; results bundle `docs/quality/results/<date>-<run>.json` plus a rendered
matrix. Comparators that require a model route other than the Test model are `blocked(model)`
unless the owner grants an exception with its own budget.

---

## 8. Measurement definitions

- 8.1 **Journey pass** = all assertions true, no console error, no 5xx in network log, correct copy on expected failures.
- 8.2 **Silent failure** = user-visible success or no message while the effect failed (ledger/state disagrees). Target 0.
- 8.3 **Time to first useful result** = signup click → first verified artifact, median of 5 fresh users (synthetic).
- 8.4 **STT WER** = word error rate on the fixed 20-clip corpus; record per model, per language, per noise level; targets set after baseline (NQA12).
- 8.5 **Cost per verified success** = settled USD ÷ passing tasks.
- 8.6 **Contract coverage** = boundaries with a contract test ÷ boundaries in `routes.json` + queues.

---

## 9. OpenRouter spend gate

Keep v1 §5 verbatim (default zero, pilot caps $0.10/run, $1/day, $5/campaign, 2 concurrent;
admission, routing, stop and reconcile rules). Additions:

- The gate covers **STT** calls too (`/api/v1/audio/transcriptions`), priced per second; reserve
  from clip duration × max model price.
- The platform key used by production (`OPENROUTER_API_KEY` on agents) is **not** the audit key.
  Create a separate capped key; production key spend is out of the audit budget and must not be used by tests.
- `allow_fallbacks: false` conflicts with the STT Whisper→Qwen fallback, which is an application
  retry, not an OpenRouter fallback: each attempt is admitted separately.

---

## 10. Execution plan (tasks for the implementer)

Each task: **Depends on · Inputs · Steps · Files · Output · Exit test · Evidence label · Model**.
"Model" is a recommendation for which class of agent should do it (Luna fine for all; mark tasks
needing extra care).

### 10.0 Parallelism map (see AGENTS.md "Parallel subagents")

| Task | Mode | Parallel with | Notes |
|---|---|---|---|
| NQA01 | lead-only | — | creates shared registers |
| NQA02 | parallel-safe | NQA03, NQA16 | owns billing/agents gate files only |
| NQA03 | parallel-safe | NQA02, NQA16 | owns `infra/scripts/quality-inventory.mjs`, `docs/quality/inventory/` |
| NQA04 | parallel-safe | NQA05, NQA06, NQA07, NQA16 | owns preflight + `required-config.json` |
| NQA05 | parallel-safe | NQA04, NQA06, NQA07 | owns contract tests; shared schema edits in `packages/types` go through lead |
| NQA06 | parallel-safe | NQA04, NQA05, NQA07 | owns state-machine tests; reconciler production runs lead-only + owner OK |
| NQA07 | parallel-safe | NQA04, NQA05, NQA06 | logging edits touch many workers: assign per-worker file sets |
| NQA08 | lead-only | NQA16 | harness and fixtures everyone depends on |
| NQA09–NQA15 | parallel-safe for test writing (one subagent per journey group, ≤6) | each other, NQA16 | fixes from findings are serial unless disjoint |
| NQA16 | parallel-safe, read-only | anything | one subagent per competitor |
| NQA17 | parallel-safe for probing | NQA18, NQA21 | S0 fixes serial, highest priority |
| NQA18 | parallel-safe | NQA17, NQA21 | |
| NQA21 | parallel-safe by substep (a–g) | NQA17, NQA18 | migration and cron enablement lead-only |
| NQA19 | parallel-safe within NQA02 budget (≤2 billable) | — | |
| NQA20 | lead-only | — | final gate |

### NQA01 — Scaffold
- Depends on: —
- Steps: create `docs/quality/` with `README.md` (how to run everything), `defects.jsonl` seeded from §3, `journeys.json` from §5 (ids, steps, assertions, roles, plans, viewports), `capabilities.json` from §7.2, result schema `results.schema.json`.
- Output/exit: files validate against schemas via `node infra/scripts/quality-validate.mjs` (new). Evidence: local.

### NQA02 — Spend gate (v1 NQA02, unchanged scope + §9 additions)
- Depends on: NQA01. Exit: model-free concurrency tests prove zero post-cap dispatch on every path incl. STT; live smoke only after owner provides the capped audit key.

### NQA03 — Inventory generators
- Depends on: NQA01.
- Steps: `infra/scripts/quality-inventory.mjs` producing `docs/quality/inventory/{pages,routes,workers,bindings,queues,crons,config,state-machines,externals}.json` from source (§4). Add `--live <env>` mode that queries Cloudflare (read-only) for deployments, secrets names, routes/domains and writes `drift-<env>.json`.
- Exit: CI job fails if generated inventory differs from committed (forces updates). Evidence: local + staging-live (read-only).

### NQA04 — Deploy preflight
- Depends on: NQA03. Steps: `required-config.json` + `deploy-preflight.mjs` (§6.3); call from `deploy-agents.sh`, workflows and a new `infra/scripts/deploy-worker.sh`.
- Exit: running against current staging and production prints all-green or lists real drift; each D-002/008/010/012/015/018/019/020 has a failing fixture case. Evidence: staging-live, production-live (read-only).

### NQA05 — Contract tests
- Depends on: NQA03. Steps: §6.1 for every boundary; start with D-001, D-009, D-013, D-014.
- Exit: deliberately reverting each fix commit makes the matching test fail. Evidence: local.

### NQA06 — State machines
- Depends on: NQA03. Steps: §6.2; start with Space (D-005, D-022) and outboxes (D-021).
- Exit: property tests green; reconciler exists for every non-terminal state; D-021/D-022 fixed in code with an **owner-authorized** production run of the reconciler (dry-run first, report counts).

### NQA07 — Failure visibility and observability
- Depends on: NQA03. Steps: §6.4 + §6.5 (request id propagation, observability blocks, operator health detail, outbox alerts).
- Exit: injected failure in each layer shows a correlation id in UI and in logs; `/health/dependencies` detail lists failing deps for operators. Deploying observability config needs owner OK.

### NQA08 — Browser harness and fixtures
- Depends on: NQA01. Steps: extend `tests/playwright.plan.config.ts` with projects for the 4 viewports/engines (Chromium, WebKit); fixtures for disposable `qa-*` tenants (create/teardown via API on staging only), mocked `my-spaces`, fake provider; axe-core integration. Document proxy setup (`HTTPS_PROXY`) and playwright path.
- Exit: J1.3 and J2.1 run on all 4 projects locally against a local stack and against staging.

### NQA09 — J1 Onboarding/identity
### NQA10 — J2 Space/Project lifecycle
### NQA11 — J3 Conversation (gated live cases)
### NQA12 — J4 Voice (corpus + WER baseline + browser matrix)
### NQA13 — J5 Work/orchestration
### NQA14 — J6/J7 Memory, knowledge, tools, automation
### NQA15 — J8/J9/J10/J11 Billing, dashboard, launch, operations
For NQA09–15 the steps are identical: implement every case of the journey group in §5 as
Playwright/vitest cases with the assertions listed; run baseline; file defects in
`defects.jsonl`; fix one defect at a time at its first failing boundary with a regression that
fails before and passes after; rerun adjacent journeys; push each fix. Exit: group pass rate
recorded, every failure has a defect id with status. Deploy fixes to staging freely only if the
owner has granted standing staging authority; production deploys per owner OK.

### NQA16 — Competitive inventory
- Depends on: NQA01. Steps: §7.1–7.2 full matrix with pinned versions and sources; at least 60 rows.
- Exit: every row has evidence level and a Naelao status; ambiguous rows listed.

### NQA17 — Security and tenancy sweep
- Depends on: NQA03, NQA08. Steps: §6.6 across all routes × principals. Exit: zero cross-tenant effects; findings filed S0.

### NQA18 — Billing and email correctness
- Depends on: NQA02, NQA05. Steps: §6.7, §6.8. Exit: ledger invariants hold under concurrency; deliverability report.

### NQA19 — Benchmark rounds and gap scheduling
- Depends on: NQA02, NQA08, NQA16. Steps: §7.3 smoke then full; owner reviews `missing`/`partial` rows and schedules builds under owning plans.

### NQA21 — Usage and billing monitoring
- Depends on: NQA02, NQA03, NQA18.
- Steps: §6.12 in order: (a) Cloudflare cost table + OpenRouter receipt fetcher; (b) `usage_rollups`
  migration + reconcile cron (idempotent); (c) metrics queries; (d) operator dashboard page;
  (e) customer usage page; (f) alerts; (g) pricing simulator + first report.
- Files: `workers/billing/src/rollups/*`, `infra/migrations/NNNN_usage_rollups.sql`,
  `packages/billing-core/src/cloudflare-cost-table.ts`, `apps/dashboard/src/app/dashboard/usage/*`,
  `apps/shell/src/app/p/[slug]/(shell)/settings/usage*`, `infra/scripts/pricing-simulate.mjs`.
- Exit: §6.12 exit checks pass on staging data. Applying the migration and enabling the cron in
  production need owner authorization. Evidence: local + staging-live.

### NQA20 — Release gate
- Depends on: all. Steps: CI target `pnpm quality:gate` running preflight, inventory diff, contract, state-machine, critical journeys (model-free), security subset; publish baseline report.
- Exit: gate green on `Mcbt5s-Backup-2`; documented as required before production deploys.

**Order:** NQA01 → (NQA02 ∥ NQA03) → NQA04 → NQA05 ∥ NQA06 ∥ NQA07 → NQA08 → NQA09 → NQA10 → NQA11 → NQA12 → NQA13 → NQA14 → NQA15 ∥ NQA16 → NQA17 → NQA18 → NQA21 → NQA19 → NQA20.
The first fixes worth doing even before the harness is complete: D-021, D-022, D-023 (small, S2–S3).

---

## 11. Owner prerequisites and decisions

| Item | Needed by | Status |
|---|---|---|
| Separate capped OpenRouter audit key ($5 lifetime, short expiry) | NQA02 live smoke | not created |
| Standing authority for staging deploys and disposable `qa-*` tenants on staging | NQA08–15 | ask |
| Production reconciler runs (D-021/D-022) | NQA06 | per-run OK |
| Deploy `synthetics` worker and observability config | NQA07 | decide |
| Comparator access (Grok Bot account; Hermes/OpenClaw self-host on a scratch machine) | NQA16/19 | decide |
| Whop checkout links (launch page) | J10 | pending |
| Scope decision: offline/local models (C-19), native mobile (C-13) | NQA16 | decide |

---

## 12. Known pre-existing test failures at baseline

Do not count as regressions; fix only under their own defect ids.
agents: `email-ocr-settings-route`, `telnyx-webhook`, `scheduled-job-dispatch`, plus three
script-engine tests that cannot import `cloudflare:workers` from repo root (`package-egress`,
`task-blackboard-integration`, `modal-sandbox-operation-status-route`); spaces:
`executive-contacts`, `gadget-mcp-crud` ×2, `project-extension-lifecycle`; router:
`preferred-language`; agent-sdk: `foundry-space`; tests/unit: `notifications-internal-notify`,
`channel-outbound-delivery` (11 tests), `usage-events-v2-migration` (4), two steward-route tests,
`model-switcher-config-resolution` (import), `workspace-prebuilt` (1), `plan/14-containers` (4);
shell tsc baseline ~142 errors in other configs. Record each as a defect in NQA01 with class `bug`
and severity S3 unless investigation shows otherwise.

---

## 13. First action when activated

NQA01: create `docs/quality/` with the seeded `defects.jsonl` (§3, 25 rows), `journeys.json` (§5),
`capabilities.json` (§7.2) and schemas; add `infra/scripts/quality-validate.mjs`; push. Then
NQA03's generator, because every later task consumes its inventories.
