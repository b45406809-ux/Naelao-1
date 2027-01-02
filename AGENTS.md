> **Handoff, 2027-01-02 (branch `claude/naelao-thread-states`):** the Claude threads that built this stopped on a usage limit. Before anything else, read `thread-states/CODEX-HANDOFF.md`: it has the repo map, commands, what is and isn't on GitHub, and the ordered checklist. `CLAUDE.md` is newer than this file; where they differ, follow `CLAUDE.md`.

# Naelao implementation instructions

## Remind the owner when the waves are done

Deferred by the owner; raise both when the last wave (W9) closes, before reporting the work complete.

1. **Scoped Cloudflare tokens** (owner, 2026-12-22 and 2026-12-23; D14-18). Staging keeps the account-wide token
   until then. For the workflows and analytics staging workers: a custom token with Account Analytics: Read only,
   saved by the owner as the GitHub Actions secret `CF_ANALYTICS_API_TOKEN`; then `deploy.yml` puts that secret,
   not `CF_API_TOKEN`, into `naelao-workflows-staging`. Never in chat.
2. **A cheap spare domain for public form pages** (owner, 2026-12-23; D15-03), for example an `.xyz`. It must not
   be the app's domain. The owner adds it to Cloudflare with a proxied `AAAA` record `*` -> `100::`; the lead then
   sets the wildcard route, `APPLICATION_HOST_SUFFIX` and `DYNAMIC_PAGE_HOST_SUFFIX`, and runs the D15-03 check.
   Use the domain directly: a second-level wildcard needs a paid certificate. Buying it is the owner's action.

## One product

Owner rule (2026-12-23): Naelao is the product; there are no other products. The `/p/[slug]` routes in
`apps/shell` serve that one default product (`naelao`, `NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG`) at the root, so
addresses are `/login`, `/dashboard/...`. Do not describe separate products or businesses to the owner.

## One UI: the new one

Owner rule (2026-12-30): `apps/shell` has one UI, the roster sidebar design
(https://claude.ai/artifact/WHwj1YSYTjSsqjgmfFgxPj), in `apps/shell/src/ui`. The old screens are deleted. Never
restore, copy or add to them, including from old commits, branches or specs that describe them.

- Build every owner-facing feature in `apps/shell/src/ui`. A feature described as a page or screen becomes a session
  (a chat plus canvas tabs that can be reordered): add or extend a panel in `ui/panels`, listed in
  `ui/panels/registry.ts`. Do not add new page types.
- Use the pieces in `ui/kit.tsx` and the styles in `ui/ui.css`. Keep it minimal. Check phone and desktop, light and dark.
- Never write "group" in the UI; say "project".
- If a merge reports an old screen "deleted in HEAD", keep it deleted and port the change into `ui`.
- Where the master spec, a component record or the queue names an old screen or component, build the same behaviour
  in the new UI and record the difference. This rule wins over that wording.

## No Cloudflare models; decisions use Jev

Owner rule (restated 2026-12-23): do not use Cloudflare's models, neither `cloudflare/*` on OpenRouter nor `@cf/*`
on Workers AI, in product code, tests or evaluations. Typed decisions and classifiers (choice, score, yes/no) use
TypeSafe Jev, `typesafe/jev-1.16`, on the OpenRouter Decisions API (`DECISION_MODEL` in
`packages/agent-sdk/src/fast-decision.ts`); check OpenRouter for a newer Jev before changing it. Jev calls are the
exception to the GLM test model below, within the same budget and spend ledger.

## Current task

W1 Core loop (owner request, 2026-12-12): finish Wave 1 of the [master spec](docs/specs/naelao-master-spec.md) §12.1 — D06 agent loop, D08 tools, D08b web, D10 billing admission — leaf by leaf, following each leaf's component record in `docs/quality/components/` and the spec text in §10. The master spec is the source of truth; when this file, the queue or a record disagrees with it, the spec wins and the difference is recorded. Each verified substep is committed and pushed. Autonomous delivery of W0–W9 is authorized by master spec §9.1 (owner, 2026-12-16): staging deploys, staging flags, synthetic example.com accounts, live staging tests and real provider recordings proceed without asking; production, rollout flags, purchases, outward messages, destructive migrations and spend beyond the ceiling stay owner-gated. The active leaf, its checkpoint and its blockers are recorded at the top of [the implementation queue](docs/operations/implementation-queue.md). W0 closed on 2026-12-13 (records in `docs/quality/components/W0/`); W1 resumes at D08b.8 item 4 (local browser fixture site), then the two baseline CI lanes. The Live plan UI plan ([docs](docs/research/live-plan-ui-plan.md)) remains open at LP9 and resumes after W1.

Owner inputs for W0 (2026-12-12): the mail sink is the dummy recipient `qa-mail-sink@example.invalid` (a reserved domain that cannot receive mail). The second staging owner is a synthetic QA account created through the existing QA seed fixtures. The OpenRouter key and its $0.60 budget are supplied by the owner through the secure credential form, not in chat.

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

- Commit and push after every step, however small (owner, 2026-12-29: a run can hit its usage limit at any moment).
  Unfinished or unverified work goes to the session branch only, marked `wip:`, never to `Mcbt5s-Backup-2`, which
  deploys staging. Verified work goes to both.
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

Owner (2026-12-28): use a cheaper agentic model than GLM 5.3 Flash. A check that calls OpenRouter directly uses
`deepseek/deepseek-v4.1-flash-1214` (12/12 on `scripts/qa/model-compare.mjs`, about a third cheaper and faster than
GLM; `docs/quality/model-compare.md`). Free models (`:free`) only where few calls are needed: the account is limited
to 50 free requests a day. A check that runs through the product uses the rule below until that model is in the plan
catalog. Changing the product's default model is a separate owner decision.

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
- No pull requests (owner, 2026-12-13): commit and push verified work directly to the default
  branch. Merge any needed work from other branches yourself, rerun its checks, then push.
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
- Execution ladder terms (owner direction 2026-12-20; spec: docs/specs/naelao-execution-ladder-spec.md
  and the master spec §0.1 addendum). Two different ladders share the word "tier" here:
  - **Target browser/computer ladder:** R1 Kitesurf (read-only) → R2 Browser Run Chromium (clicks,
    forms, vault login) → R3 container CLI → R4 container desktop. The lowest rung that has every
    required capability runs the job.
  - **Code execution (D08):** Tier 1 just-bash (in the Worker; on in staging, production behind
    `JUST_BASH_ENABLED`), Tier 2 isolate (Dynamic Worker, Python/Wasm, run_js), Tier 3 Workflow,
    then the container.
  - **Current production Tier 1 shell is legacy:** `virtual-posix.ts` and `r2-workspace.ts`
    `executeVirtualShell` run production until the owner flips `JUST_BASH_ENABLED`. Two shells mean
    two behaviours; do not describe just-bash as legacy, and do not remove the old shell.
  - **Numbers in code are legacy:** `script-engine/execution-ladder.ts` numbers its tiers 1 sqlite_fs,
    2 isolate, 3 workflow, 4 kitesurf, 5 chromium, 6 container. That numbering is not the target
    ladder above. The "Tier 6 design" link below is the project runtime, a separate concept.
  - Do not delete a legacy path without an owner ruling. The only switch is a flag flip, and a
    rollout flag is never enabled in production without owner authorization.
- Only WorkspaceCoordinatorDO checked publication advances canonical state. Restore and upstream
  sync target staging. Default to `checked_handoff` and require runtime evidence for any requested
  `live_single_writer` mode. Preserve AgentPort independence, guest isolation, version and
  generation fences, and approved retention. Record external operations before dispatch and
  reconcile uncertain outcomes before retrying.
