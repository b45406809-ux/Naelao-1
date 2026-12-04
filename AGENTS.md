# Naelao implementation instructions

## Current task

**Owner priority override (2026-12-03):** the owner said “Start now” on the queued [single-owner bots, groups and caller-pays plan](docs/research/single-owner-bots-groups-caller-pays-and-rename-plan.md), promoting it ahead of staging QA. P0–P5 and P6.1–P6.10 are pushed; P6.10 `ddfede4d` is deployed (`47343456414` succeeds). CI `47343456561` passes lint/typecheck and the SDK test; broad baseline failures are in the queue. P7.1 authorization discovery is recorded in `docs/research/group-sdk-api-contract.md`. P7.2.1 safe group transcript SDK foundation is committed at `c80e9efa` and deployed to staging (`47349435507`). P7.2.2 `ecc9a671` defines the typed extension invocation envelope and pinned-installation group authority resolver. Focused SDK/Spaces tests and typechecks pass; CI `47355085626` passes lint/typecheck and changed tests, with broader baseline failures recorded in the queue. Staging deploy `47355085645` succeeds. The adapter is not connected to an executable workflow yet. **Ruling:** defer P7.2.3 extension runtime access until a trusted group trigger and host-side effect dispatcher exist; the current repository has neither, so the adapter stays unexposed. **P7.3.1 checkpoint:** board code `ba80aa38` is deployed to staging (run `47359640459` succeeds). A no-credential request to the router workers.dev board URL returns expected 401 with request id `b2ad1c16-d005-4f2a-b914-9ef1cf854bc3`. Focused SpaceDO suites pass 24/24, Router path tests 160/160, Client SDK group tests 3/3, with all corresponding typechecks passing. CI `47359640801` also identified a stale migration version assertion; follow-up `b39424d7` updates it to 179 and adds table checks (local focused tests 13/13). **P7.3.1 closeout:** CI `47361673238` passes lint/typecheck; broad repository test, contract, package/worker, native Node and generated inventory checks remain red. Staging `47361673369` succeeds through schema gate, Workers, Pages and health. Follow-up `b39424d7` passes focused tests 13/13. **P7.3.2 staging acceptance:** route fix `01318ed5` deployed in workflow `47371189566`; scoped host/guest chat aliases return 200. Host-created task persisted on a later read; the guest bot accepted read-only access and saw the task with no mutation controls. Screenshots are in `docs/quality/benchmarks/evidence/`. Middleware tests 4/4, all Shell tests 72 files/225 tests, Shell typecheck and diff check pass. CI lint/typecheck pass; broad repository suites and generated inventory remain red as recorded in the queue. Intermittent Space read API 500s during `/bots` loading extend NQA-010; one request ref is `153ce9e5-1609-499f-8af6-32bac2718f6f`. No model calls, agent runs or external messages. **P7.2.3 checkpoint:** `5aa52605` is pushed and staging deploy `47381998181` succeeds. CI `47381998242` passes lint/typecheck and all changed tests, while broad repository suites retain baseline failures; full local Agents/Spaces suites also show unrelated existing failures. Independent review identified two gaps, and the local follow-up closes them: signed mentions of the host bot now receive a stored-owner-bound group trigger, and member metadata no longer returns free-text `accepted_target`. A further transcript audit found system, tool-result and assistant tool-call rows; group reads now exclude them and expose only user/final-assistant messages. Focused correction suites pass Agents workflow/state 29/29 and Spaces group authority 2/2; a journal replay test rejects changed group bindings. SDK build, both worker typechecks and diff check pass. **Next:** push the corrections and verify CI/staging, then complete replay/revocation and authorized staging acceptance. After P0–P7, resume staging QA, then planner roles NPR4/NPR5.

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

Active plan: [Single-owner bots, group chats, caller-pays billing, and project-to-bot rename](docs/research/single-owner-bots-groups-caller-pays-and-rename-plan.md), P0–P7. The owner-reaffirmed specification received 2026-12-04 is already represented by this plan and its P0 inventory; do not create a duplicate plan. P6.10 SDK methods are deployed at `ddfede4d`. P7.1 authorization discovery, P7.2.1 transcript foundation and P7.2.2 invocation contract/resolver are recorded in `docs/research/group-sdk-api-contract.md`; P7.2.1 `c80e9efa` is deployed to staging (`47349435507`). P7.2.3 code is deployed in `95001f01` (staging `47386101141` succeeds); CI `47386101376` passes changed suites, lint and typecheck while broad unrelated test/inventory failures remain. Live cross-owner acceptance is blocked because invitation redemption requires verified email and only fake addresses are authorized. P7.4.1 inventory is complete in `docs/research/group-first-party-extensions-inventory.md`, including the group install contract and scoring rulings. P7.4 is complete: extension registry, enforcement, task board, leaderboard and host/guest UI checks are deployed; staging acceptance is recorded in the plan. Cross-owner live acceptance remains blocked pending a verified controlled test inbox, with no verification bypass. P3 caller-pays code and caps are recorded in the plan; live caller-pays acceptance remains blocked pending an authorized second account. **Next exact task:** resume the ready NQA10 J2.4 staging QA checkpoint, then planner roles NPR4/NPR5. NQA09/J1 and NQA10/J2.1–J2.3 are already closed. Production remains off limits.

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
