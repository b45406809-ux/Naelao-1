# Naelao implementation instructions

## Current task

**Owner priority override (2026-12-03):** the owner said “Start now” on the queued [single-owner bots, groups and caller-pays plan](docs/research/single-owner-bots-groups-caller-pays-and-rename-plan.md), promoting it ahead of staging QA. P0–P1, P2 and P3 are implemented; P3.3.5 live two-owner caller-pays acceptance remains blocked pending a second authorized staging account and natural quota. P4.1 ownership transfer (`fbd4acb8`, staging `47271813647`), P4.2 pause (`1a11c65b`, migration 175, staging `47274725768`) and P4.3 metadata-only admin group removal (`49c856ca`, staging `47276916000`) are deployed. P4.3 focused Spaces and Router tests pass 11/11 and 152/152; CI lint/typecheck pass and focused group-thread tests pass 11/11. Broad CI remains red: unit/integration 91/344 files and 374 tests; contracts 2/17 files and 2 tests; package/worker 15/835 files and 23 tests; generated quality inventory drift. Keep these failures open and unclassified. P5.0 conversion rules are recorded (`f0783744`); P5.1 additive conversion/quarantine ledger schema is pushed (`0198453c`) and staging deployed (`47279120183`), with migration replay tests passing 11/11. P5.2 read-only admin preview (`a3c5181f`) is deployed (`47280601261`). P5.3.1 bounded conversion code is pushed as `21e28577`: Spaces conversion/preview/migration tests pass 32/32, Spaces typecheck passes, Router route tests pass 154/154, and `git diff --check` passes. The endpoint requires current Space-admin authority and explicit confirmation, processes at most 20 rows with groups first, records per-source idempotent outcomes, and keeps quarantined identity mapping plus original malformed group roster JSON in a private metadata ledger. CI `47284843776` passes lint, full workspace typecheck and focused changed suites; its broad failures remain in the existing categories (unit/integration 91/344 files and 374 failures; contracts 2/17 and 2 failures; package/worker 15/836 and 23 failures; native Node 60/61; stale quality inventory). Staging `47284843749` passes schema preflight, Workers, Pages and health. No staging data conversion was invoked. Live staging acceptance on an isolated QA Space passes: public-bot preview candidate=1/ready=1; convert processes and converts one project; preview then reports zero candidates and one conversion; repeat processes zero; owner readback shows private visibility; anonymous conversion returns 401 and invalid confirmation 400. No LLM call. Next: audit remaining legacy sharing routes/UI and retire writers per Space only after preview shows zero unprocessed candidates and quarantined legacy ACL bypasses are revoked; staging only. Staging only; no production deploy. Update the plan and queue checkpoint after every push, and keep this file identical to `CLAUDE.md`. After this plan, resume staging QA, then planner roles NPR4/NPR5.


**Staging restore (owner, 2026-12-01):** after the month pause and full Cloudflare teardown, the owner asked to
restore **staging only** ("Restore staging when we are done we can push the full fine version to prod"). Staging D1, KV,
queues, R2 and Pages projects were recreated (new IDs in the worker TOMLs); the `deploy.yml` workflow is re-enabled and
deploys staging on push to `Mcbt5s-Backup-2`. Production stays deleted and `deploy-prod.yml` stays disabled until the
owner explicitly approves the production push. The six original R2 buckets were kept (lifecycle rules removed).
**Models (owner, 2026-12-01):** every chat, embedding, speech and vision call goes directly to OpenRouter; GLM 5.3
Flash (cheapest provider) is the default for everything; Cloudflare AI Gateway and Workers AI model paths are removed and
nothing falls back to them. Media defaults live in `packages/billing-core/src/media-models.ts` and Spaces override them in
`productConfig.modelConfig`. Staging needs `OPENROUTER_API_KEY` on agents, spaces, knowledge and eval, and
`CF_ANALYTICS_API_TOKEN`/`CF_ACCOUNT_ID` on analytics (owner to set).
naelao.com hosts the managed-assistant offer site (`sites/naelao-com`, Pages project `naelao-site`) and intel.naelao.com
the intelligence offer (`sites/intel`, Pages project `naelao-intel`).

**Priority override (owner, 2026-11-30):** finish the [planner roles / worker roster / just-bash plan](docs/research/naelao-planner-roles-and-worker-roster.md)
(tasks NPR1–NPR7) before resuming NQA10. Read its checkpoint table first and continue from the last row; update
that table after every pushed substep. The owner approved production deploys for this work; the production
`JUST_BASH_ENABLED` flag flips only after the NPR6 live proof.

Active plan: [Single-owner bots, group chats, caller-pays billing, and project-to-bot rename](docs/research/single-owner-bots-groups-caller-pays-and-rename-plan.md), P0–P7. P4.3 is deployed (`49c856ca`; staging `47276916000`). P5.0 conversion rules, P5.1 additive ledger/quarantine schema, and P5.2 admin-only read-only preview (`a3c5181f`; staging `47280601261`) are complete. P5.2 CI `47280601236` passes lint, full workspace typecheck, conformance and focused tests; broad suite failures remain open/unclassified. Next: implement P5.3 bounded, idempotent conversion and deterministic SQLite tests. Retain old sharing tables/columns; their deletion and any production deployment need separate owner approval. P3.3.5's two-owner live acceptance remains blocked pending a second authorized staging account and natural quota. After the plan, resume staging QA, then planner roles NPR4/NPR5.

Keep this pointer and `CLAUDE.md` in sync (`cp AGENTS.md CLAUDE.md`).

## Autonomous run mode

**Branch authority.** The source of truth is the fetched remote ref `origin/Mcbt5s-Backup-2`, never a
local branch of the same name. Your checkout may be on any local branch (`work`, a worktree, a
session branch). A stale local `Mcbt5s-Backup-2` is not a conflict: ignore it or fast-forward it
to `origin/Mcbt5s-Backup-2`. Run `git fetch origin Mcbt5s-Backup-2`, confirm `HEAD` equals or
contains `origin/Mcbt5s-Backup-2`, and push with `git push origin HEAD:refs/heads/Mcbt5s-Backup-2`.
Files that the active plan says a task will create (for example `docs/quality/`) are expected to be
missing until that task runs; creating them is the work, not a conflict.


When started with **start**, **continue** or **run autonomously**, work without stopping until
every task in the active plan, and then every ready task in the queue, is done.

1. **Substep commits.** Split each task into substeps that can be checked alone. After each
   substep passes its checks, commit and push it immediately (fetch, integrate, ancestor check,
   `git push origin HEAD:refs/heads/Mcbt5s-Backup-2`). Record in the queue checkpoint: task,
   substep, commit, what passed, what remains, exact next action. Never batch many substeps.
2. **Never stop to ask.** Make the reasonable decision, record it in the queue as
   `Ruling: <decision> — <why> — <cost if wrong>`, and continue. Stop a task (not the run) only for
   an action that needs separate authorization (below); record it as `Blocked: <action> — <resume
   condition>` and move to the next independent substep or task.
3. **Environment outages.** If the shell, network, git remote, package registry or Cloudflare API
   fails, record the failure, then retry with backoff (30 s, 1, 2, 5, 10 min, then every 10 min).
   While waiting, continue any work that does not need the failing resource. When it returns,
   verify the remote contains your last commit (fetch; recover local commits if not), note what is
   fine, and resume from the last pushed checkpoint. Never discard local work.
4. **Outside commits.** Before every push and at every task boundary, fetch and inspect commits
   you did not make (`git log --format='%h %an %s' <last-seen>..FETCH_HEAD`). Integrate them
   without force or reset. Record them in the queue under `Outside changes seen`.
   - A new plan or queue item that does not touch the active plan: note it and leave it queued;
     do not switch.
   - A change that updates, extends or contradicts the active plan or its spec: re-read it, update
     the active plan's remaining tasks and the queue to match (the newer owner-authored text wins
     over your earlier rulings), note the change and its effect, and keep going from the updated plan.
   - A change to files you are editing: merge, rerun that substep's checks, then continue.
5. **Authorization gates still apply.** Autonomy never authorizes production deploys, rollout flag
   enablement, paid purchases, outward messages, destructive remote migrations, or new live-model
   spend beyond an owner-configured budget. Skip and record these; do everything around them.
6. **Finish.** When the active plan is complete, apply the queue's readiness review, point
   *Current task* at the next ready plan and continue. End only when no ready work remains, and
   leave a final checkpoint listing blocked items with resume conditions.

## Start or resume

When the user says **start** or **continue** in this repo, run the implementation queue on
`origin/Mcbt5s-Backup-2`. Use one session, one plan and one task at a time. Begin with the first
concrete action in the queue. A status summary, verified checkpoint or push is an intermediate
result. Keep working through ready tasks until the queue is complete, the user redirects the
session, or a specific blocker leaves no ready work.

## Checkout and recovery

1. Find the Naelao checkout. Check its remote, branch, working tree and local-only commits.
   Fetch `origin/Mcbt5s-Backup-2` before choosing work. In a fresh environment, start from
   that fetched commit. If the current checkout contains other work, use a separate worktree
   or clone and preserve the existing files and commits.
2. Read the [implementation queue](docs/operations/implementation-queue.md) from the recovered
   checkout. Follow its active task and latest checkpoint, then read only the relevant plan,
   ledger entries and source. If the pointer below is stale or absent, the queue decides what
   to resume or promote. Compare saved evidence with the code before repeating any step.
3. In an existing checkout, recover useful local work before restarting it from the remote.
   After an interruption during a push, fetch and check whether the remote already contains
   the commit. If the environment is still starting or reconnecting, wait for readiness and
   resume from the checkout when it returns.

## Save progress inside each task

- Break the active task into small slices that can be checked on their own. Commit and push
  each coherent slice as soon as its relevant checks pass, even while the task is still open.
  Include the work and a brief handoff that states what passed, what remains, and the exact
  next action. Keep the task checkbox open until its acceptance criteria are met.
- Fetch before pushing, then verify the remote contains the checkpoint commit. If a push
  fails, preserve the local commit, check the remote and retry safely. Treat the latest
  confirmed remote commit as the recovery point for a fresh environment.
- When a task is verified, check it off and point this file at the next ready task in the
  same plan. When that plan has no ready work, advance to the next plan. Record blockers
  and their resume conditions in the queue. Before declaring that nothing is ready, apply
  the queue's [readiness review](docs/operations/implementation-queue.md#before-stopping-for-blockers)
  to all unfinished plans. Include the queue and pointer transition in the checkpoint,
  then continue. Remove the Current task section only after that review finds no ready work.
- Keep checkpoint detail in the queue and linked ledgers. Reuse existing requirement IDs
  and code for overlaps. Verify reachable callers and distinguish mock, local and live
  evidence.

## Test model

Every test or live check that calls an LLM uses GLM 5.3 Flash through OpenRouter on the cheapest
provider: model id `z-ai/glm-5.3-flash` (stored in Naelao as `openrouter/z-ai/glm-5.3-flash`; not
`-flashx`, `:batch` or `z-ai/glm-5.3`) with request body `provider: { sort: "price",
require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 },
preferred_max_latency: { p90: 3 } }` (`OPENROUTER_CHEAPEST_PROVIDER_ROUTING` in billing-core): cheapest
non-4-bit endpoint first; 4-bit endpoints failed tool calls far more often; the two preferences move
slow or degraded endpoints last and never block a request). It is also the
free plan's default model. Keep test prompts tiny. Do not use another model for tests unless the
test is specifically about that model.

## Parallel subagents

When the runtime can run subagents (up to six at once), use them under these rules:

1. **Lead owns git.** Only the lead agent commits, pushes, edits the queue, `AGENTS.md`,
   `CLAUDE.md` and shared registers (`docs/quality/defects.jsonl`, inventories, `routes.json`).
   Subagents work in their own worktree or on an assigned file set and return a patch, the commands
   they ran and their results. They never push.
2. **Disjoint file ownership.** Each assignment lists the paths the subagent may change. Two
   concurrent subagents never own the same file. A patch that touches unowned paths is rejected.
3. **Lead verifies before committing.** Apply one patch at a time, rerun its checks plus the
   affected worker's `tsc`/vitest, review the diff, then commit and push it as one substep. If two
   patches conflict, merge the first, then rebase the second subagent's task on the new tip.
4. **Lead-only actions:** deploys (staging one at a time; production only with owner
   authorization), Cloudflare/D1 writes, secrets, and anything under an authorization gate.
5. **Shared spend.** All live model calls from every subagent go through the NQA02 gate; at most
   two subagents may run billable calls at once. Without the gate, subagents run model-free only.
6. **Read-only work is free to parallelize:** research, log reading, reproduction, inventory,
   competitor analysis, drafting tests.
7. **Fixes stay serial** unless their file sets are disjoint and independent; record the plan.
8. **Outages:** subagents continue offline work; only the lead waits for the remote. Record each
   subagent's assignment, files and returned result in the queue checkpoint.
9. Within one task, split by role when it speeds things up: reproduce · read logs/trace ·
   write failing regression · draft fix · review.

## Repository rules

- Read nested AGENTS.md files before editing their paths. Use the pinned Node and pnpm versions
  from the repo and a frozen lockfile. Preserve existing work and untracked files.
- Fetch and safely integrate `origin/Mcbt5s-Backup-2` before each authorized checkpoint push.
  Use `git push origin HEAD:refs/heads/Mcbt5s-Backup-2` once the fetched tip is an ancestor
  of the intended commit.
  Preserve both sides of any divergence. Avoid force pushes, resets and cleaning away work.
- Production deployment, rollout enablement, paid purchases, destructive remote migrations
  and external messages require separate authorization. Keep rollout gates disabled until
  accepted. Protect credentials and report unverified provider behavior, prices and live results
  as such.
- Preserve identity, tenant and project boundaries, revocable grants, billing admission and
  checked workspace publication. The [Tier 6 design](docs/research/single-project-tier-6-runtime-plan.md)
  permits one Naelao-managed Cloudflare allocation per Project across branches and tools.
  Agent37 through AgentPort and tunnel computers are explicit tools with separate filesystems
  and authorized transfers. Preserve tunnel consent and legacy runtime erasure.
- Only WorkspaceCoordinatorDO checked publication advances canonical state. Restore and upstream
  sync target staging. Default to `checked_handoff` and require runtime evidence for any requested
  `live_single_writer` mode. Preserve AgentPort independence, guest isolation, version and
  generation fences, and approved retention. Record external operations before dispatch and
  reconcile uncertain outcomes before retrying.
