# Naelao implementation instructions

## Current goal — Naelao master optimization programme

The active goal is [Naelao Master Spec](docs/specs/naelao-master-spec.md), Parts 0–19.
When the owner says **start**, **continue** or **run autonomously**, fetch the remote, read this
file and the spec, then execute this goal until its acceptance criteria are met or every remaining
item is explicitly blocked. The spec is the source for programme scope, ordering, budgets and
acceptance; verify each finding against current code and existing evidence before acting. The older
NQA11 current-task pointer in `CLAUDE.md` is historical: follow this goal while preserving its
applicable git, staging, authorization and safety rules. Reconcile overlapping work with existing
plans and records; do not duplicate completed implementation or treat historical mock evidence as
live acceptance.

**First action in the next session:** read Parts 0–9, 12 and 13–19 of the spec, inspect the latest
queue checkpoint and current source, then establish W0's ordered substeps in
`docs/operations/implementation-queue.md`. Start W0 with the first independently ready substep in
§12.1 and §4.4; use §10.0's severity ordering when confirming and fixing findings. The spec is
already present; do not recopy or edit it merely to activate the goal. Review the relevant Part 10
leaf and its dependencies before every task, and re-read this goal and the applicable spec sections
at each task boundary and after recovery.

**Outstanding programme** (track detailed leaf status and exact next actions in the existing queue
and component records; these unchecked rows are scope, not claims that prior work is absent):

- [ ] W0: staging lab, safe seed tooling, fixture generators, spend ledger, component record and
  scoreboard, journey runner and production seed-flag guard.
- [ ] W1: agent loop, tools, browser/web and billing admission.
- [ ] W2: security and approvals, identity, Space isolation and checked publication.
- [ ] W3: single-owner bots, chat kinds and groups, caller-pays and bot/chat naming.
- [ ] W4: memory, planning and delegation, templates, skills and extensions.
- [ ] W5: scheduling, notifications and events; execute Part 18's S0–S7 alongside D09.
- [ ] W6: connectors, customer channels, email, voice and AgentPort.
- [ ] W7: user interfaces, public sites and SDKs.
- [ ] W8: observability, platform, soak, chaos, security and full benchmarks.
- [ ] W9: remaining Part 11 product gaps, in the specified order.
- [ ] Parts 13–19: research and reproducible comparisons; free-model evaluation and paid inference
  campaign; realtime voice and background work; Decisions API and customer voice capacity; repeated
  research waves; mcpfs evaluation; scheduled jobs; and pstack evaluation. Integrate these into
  their relevant waves and record evidence and unresolved gates.
- [ ] Apply Part 12.3's programme-wide completion gates; retain unfinished and blocked items with
  precise resume conditions rather than declaring completion from a checkpoint alone.

Follow Parts 2–8 for each leaf: locate, understand, decompose, research, define metrics, test,
record evidence, fix confirmed defects, benchmark and close. Label evidence mock, local,
staging-live or production-live; use existing registers and the queue, and checkpoint each verified
substep with its exact next action before committing and pushing. If interrupted, resume from the
latest verified remote checkpoint. A blocked live task does not stop independent work.

**Spend:** enforce the spec's applicable ceilings and allocations, including Part 15.5's shared
$2 paid-inference campaign for Parts 14–16 and Part 18; earlier or larger ceilings do not add to it.
Include existing charges and outstanding reservations across sessions and subagents, use free or
fixture tests first, record actual spend and stop paid admissions at the applicable cap. Outside that
campaign the spec's default session ceiling is $10 unless the owner sets a lower applicable limit.
Use the approved model routing and the spec's explicit model-under-test exceptions. Keep staging,
account, quota, credential, deployment and other authorization boundaries in the spec and repository
instructions. A new session must not interpret this goal as permission to bypass a quota or a gate.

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
