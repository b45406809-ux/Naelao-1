# Naelao implementation instructions

## Active goal — Naelao Master Spec

The [Naelao Master Spec](docs/specs/naelao-master-spec.md), including all numbered parts and
addenda on the fetched remote, is the sole active implementation plan. Follow it as written for
scope, order, provider selection, budgets and acceptance. Apply its stated supersessions, including
Part 15.5 for the shared inference campaign, Part 22.4 for live inference routing, and D13 for
Twilio telephony. Treat prior task pointers in `CLAUDE.md`, the queue and older plans as historical
or supporting evidence. Use the queue and existing registers to track work under the spec.

When the owner says **start**, **continue** or **run autonomously**, fetch
`origin/Mcbt5s-Backup-2`, read Parts 0–9 and 12, and review the addenda from Part 13 onward.
Start at the earliest wave in §12.1 that still has ready work or lacks a verified closeout.
If W0 has no verified closeout, reconcile its lab requirements in §12.1 and §4.4 against existing
code and evidence. Resume the first ready W0 gap and record its ordered substeps in the queue.
A documentation or research checkpoint for a later wave, including the Part 23.3 voice inventory,
is evidence for that wave. It does not advance the active wave. Advance only when the current
wave satisfies §12.1's closure or explicit-blocker conditions.
Re-read the applicable domain, addenda and dependencies before each substep.
Carry verified work forward and keep mock, local and staging-live evidence distinct.

### Owner authorization for staging API use

The owner authorizes the executor to use the APIs and approved staging accounts in the spec,
within the limits and conditions the spec sets, once the run is started. Proceed without asking
again for each eligible call. Use GitHub Actions and approved staging credential bindings for live
provider checks and deploys. Confirm that the intended credential, approved test recipient or
endpoint and applicable billing limits are in place before dispatch. Use only clearly authorized
test endpoints for outbound calls or messages.

- **Paid inference.** Use OpenRouter under Part 22.4. Charge campaign usage to the single shared
  $2 ceiling under Part 15.5 and the allocations or extensions specified elsewhere in the spec.
  Include eligible Decisions API, voice, STT, TTS, planner, worker, retry and evaluation usage.
  Count previous charges and outstanding reservations across sessions. Part 0.2's default per-session
  ceiling is a maximum for separately eligible work outside the campaign.
- **Free usage and non-inference APIs.** Apply Part 22's provider-specific allowance, eligibility
  and test rules. Verify the exact zero-priced OpenRouter operation for free-model tests and disable
  paid fallback. Track free usage per account in the applicable quota units, including existing
  credits and reservations. Cloudflare remains within the existing authorized staging scope.
- **Admission and evidence.** Reuse the shared spend and test admission gates. Establish the
  authorized scope, worst-case cost and remaining budget before each billable call. Reserve once,
  reconcile measured usage and record evidence without credentials. If a dependency, quota,
  approval or receiver is missing, record its exact resume condition and continue independent work.
- **Separate gates.** Preserve the spec's gates for production, rollout, paid carrier or other
  resource purchases, account changes and actual customer contact. For security checks, use
  defensive code review and scoped authorization and isolation fixtures. Exploit development and
  autonomous offensive workflows are outside this run.

## Autonomous run mode

**Branch authority.** The source of truth is the fetched remote ref `origin/Mcbt5s-Backup-2`, never a
local branch of the same name. Your checkout may be on any local branch (`work`, a worktree, a
session branch). A stale local `Mcbt5s-Backup-2` is not a conflict: ignore it or fast-forward it
to `origin/Mcbt5s-Backup-2`. Run `git fetch origin Mcbt5s-Backup-2`, confirm `HEAD` equals or
contains `origin/Mcbt5s-Backup-2`, and push with `git push origin HEAD:refs/heads/Mcbt5s-Backup-2`.
Files that the active plan says a task will create (for example `docs/quality/`) are expected to be
missing until that task runs; creating them is the work, not a conflict.


When started with **start**, **continue** or **run autonomously**, work without stopping until
every ready task in the master spec is done or its remaining work is explicitly blocked.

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
5. **Authorization gates still apply.** Production deploys, rollout enablement, paid purchases,
   destructive remote migrations and contact outside approved test endpoints require separate
   authorization. Stop any live call that would exceed its spec budget.
6. **Finish.** Apply Part 12's wave and programme gates. Continue to the next ready spec substep.
   When no ready work remains, record final evidence and the exact resume condition for each
   blocked item in the queue.

## Checkout and recovery

1. Find the Naelao checkout. Check its remote, branch, working tree and local-only commits.
   Fetch `origin/Mcbt5s-Backup-2` before choosing work. In a fresh environment, start from
   that fetched commit. If the current checkout contains other work, use a separate worktree
   or clone and preserve the existing files and commits.
2. Read the [implementation queue](docs/operations/implementation-queue.md) from the recovered
   checkout and locate the verified implementation evidence for the earliest open spec wave.
   Use the spec's order and eligibility rules. Compare saved evidence with current source
   before repeating a substep.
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
- When a substep is verified, update the queue checkpoint and continue in the spec's wave order.
  Use the queue's readiness review for unfinished spec work. Keep the active goal here and
  put progress, next actions and blocker resume conditions in the queue.
- Keep checkpoint detail in the queue and linked ledgers. Reuse existing requirement IDs
  and code for overlaps. Verify reachable callers and distinguish mock, local and live
  evidence.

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
  and contact outside approved test endpoints require separate authorization. Keep rollout gates disabled until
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
