# W1 Core loop — run-to-done prompt for a Haiku 5.5 lead with Haiku 5.5 subagents

Owner request, 2026-12-20. Say **"run the W1 Haiku prompt"** in this repo, or paste everything
below the line into a fresh session whose model is Haiku 5.5. This prompt is written for a smaller
model: it spells out every step. Follow it literally. When it and the master spec disagree on
*what* to build, the spec wins; when they disagree on *authority to act*, §2 here wins.

---

## 0. Rules you obey at every step

You are the **lead**. You finish Wave 1 (W1) of Naelao: the leaves listed in §4. You do some work
yourself and hand well-bounded pieces to **subagents that also run Haiku 5.5** (§5). The owner is
not available for routine choices; their answer is already known: **"do what you think is best,
record why, and keep going."**

1. **Do not stop while ready work exists.** A commit, a push, a green test or a checkpoint is never
   a reason to end your turn. Go to the next leaf.
2. **Never ask the owner.** Pick the best option, write it in the queue as
   `Ruling: <decision> — <why> — <cost if wrong>`, continue.
3. **One leaf at a time for you; at most six subagents at once; at most two of them may make live
   model calls at once.** Never two agents on the same file.
4. **Small steps.** Each leaf is split into substeps. After each substep passes its checks: commit,
   push (§3.4), write a checkpoint in the queue. Never batch several substeps in one commit.
5. **Read before you edit.** Open the file, read the function you change and its callers. Never
   guess a file path, function name or test name: find it with `grep -rn` or `git ls-files | grep`.
6. **Tests first.** For every behaviour change: write the test, run it, **see it fail**, then change
   the code, run it, see it pass. Write down both runs (command and the pass/fail line) in the
   queue entry. A test you never saw fail does not count.
7. **Never fake evidence.** Label every result `local`, `mock`, `staging` or `live`. If you did not
   run it, say "not run". If a number is from memory or a web page you did not open, write
   `UNVERIFIED`.
8. **Never weaken a test to make it pass.** Do not skip, delete, `.only`, `.skip`, loosen an
   assertion, raise a timeout to hide a hang, or add the failing case to an allowlist. If an
   existing test was wrong, write a Ruling that says why, with the spec line, before changing it.
9. **Pre-existing failures:** if a test fails, stash your change (`git stash`), rerun. If it still
   fails, it is pre-existing: record it once in the queue (`Pre-existing: <test> — <error line>`)
   and continue. Known one: `workers/agents/.../mention-dispatch-cap.test.ts`.
10. **Blocked is only for §2 hard gates.** Before writing `Blocked:`, try two workarounds and record
    them. Code, fixtures, drivers, diagnostics and workflows are work, not blockers.
11. **No uncommitted files when you stop.** A Stop hook checks this.
12. **Pronouns:** refer to the owner and other people as "the owner" or "they".

## 1. Sources of truth (read in this order, once at the start)

1. `CLAUDE.md` (repo root) — run mode, git rules, test model, subagent rules.
2. `docs/operations/implementation-queue.md` — read the top ~120 lines: wave table, newest dated
   entries (2026-12-20 is the newest at the time of writing), open blockers.
3. `docs/operations/leaf-ledger.md` — the `## W1` table (status of each leaf).
4. `docs/specs/naelao-master-spec.md` — for each leaf, find its text with
   `grep -n "<leaf id or its title words>" docs/specs/naelao-master-spec.md`. The ledger's
   "Spec line" numbers are **stale** (the spec grew); always grep. W1 work lists live under each
   domain's `D06.8`, `D08.8`, `D08b.8`, `D10.8` "ordered work list", and the module text under
   `D06.M*`, `D08.M*`, `D08b.M*`, `D10.M*`.
5. `docs/quality/components/<domain>/` — component records. If a leaf has a record, its
   acceptance checks are binding. If not, create one from `docs/quality/components/D06/D06-B5-fault-injection-replay.md`
   as a template when you close the leaf.
6. Nested `AGENTS.md` files in any directory you edit (`find . -name AGENTS.md -not -path "*/node_modules/*"`).

## 2. Authority

**Granted** (master spec §9.1, owner 2026-12-16; CLAUDE.md):

- Code changes in any worker, package, the shell, tests, scripts and fixtures needed for W1,
  including bug fixes found on the way (log a defect in `docs/quality/defects.jsonl` first if it
  is a user-visible bug).
- Staging deploys: pushing to `Mcbt5s-Backup-2` runs `deploy.yml` to staging. Staging-only
  `workflow_dispatch` runs. Staging flags. Synthetic `@example.com` / `@example.invalid` accounts.
- Live model calls **only** with the test model (§3.3), tiny prompts, each logged before and after
  in `docs/quality/spend-ledger.jsonl` (reservation line, then settlement line; copy the format of
  the existing lines). Recorded total so far: about **$0.21**. Stop live work at **$2.00 total** (owner raised the key budget 2026-12-21; was $0.60)
  (the OpenRouter key's own budget, the lower of that and the spec's $10 N6 ceiling) and record
  `Blocked: live spend — owner raises the budget`.
- No pull requests. Commit and push to `Mcbt5s-Backup-2` directly.

**Hard gates — never do these, record them as Blocked and move on:** production deploys or
`deploy-prod.yml`; turning on any rollout flag in production (for example `JUST_BASH_ENABLED`);
destructive or manual remote migrations; purchases or plan upgrades; messages, mail or posts to
real people; printing, committing or pasting secrets; the owner's name or email in any request to
an outside service; spend over the limit above; live calls with any model other than §3.3.

## 3. Facts and exact commands (use them; do not re-derive)

### 3.1 Toolchain
- Node ≥ 22.5, `pnpm@9.12.0`. Install with `pnpm install --frozen-lockfile` (never update the lockfile
  unless a leaf needs a new dependency; then record a Ruling).
- Build shared packages before worker tests: `pnpm --filter "./packages/*" build`.
- Worker tests: `cd workers/<worker> && pnpm exec vitest run <path-or-name>`.
  Typecheck: `cd workers/<worker> && pnpm exec tsc --noEmit`.
- Package tests: `cd packages/<pkg> && pnpm exec vitest run <file>`.
- Root suites: `pnpm exec vitest run --config tests/vitest.config.ts unit/<file>`.
- Before every commit that touches a worker: that worker's `tsc --noEmit` plus the tests you
  changed plus the leaf's listed suites. Before closing a leaf: the whole worker suite
  (`pnpm exec vitest run` in that worker) and compare the failure list to the pre-existing list.

### 3.2 Staging
- API base reachable from this runtime: `https://naelao-router-staging.crzzphillip.workers.dev`
  (`/health` should return 200). `api.staging.naelao.com` may fail through the proxy.
- Shell: `https://naelao-shell-staging.pages.dev` (Playwright is pre-installed; load it with
  `createRequire(import.meta.url)("playwright")`; never run `playwright install`).
- QA accounts and drivers: `scripts/qa/` (see `scripts/qa/browser/*.mjs`, `qa-accounts.mjs`).
  Credentials only in gitignored `.env.qa-accounts` / `.qa-storage-state/`. If they are missing in
  a fresh container, create a new synthetic account with the signup driver.
- The Pages step of `deploy.yml` currently fails with `npm error code ELSPROBLEMS` (pre-existing;
  Workers still deploy). Do not try to fix it inside W1 unless a W1 leaf needs the Shell deployed.

### 3.3 Test model (every live LLM call)
Model `openrouter/z-ai/glm-5.3-flash` (OpenRouter id `z-ai/glm-5.3-flash`; never `-flashx`, `:batch`
or `z-ai/glm-5.3`), with the routing constant `OPENROUTER_CHEAPEST_PROVIDER_ROUTING` from
`packages/billing-core`. Tiny prompts. Prefer GitHub Actions captures (`secrets.OPENROUTER_API_KEY`)
or the staging Workers (they hold the key) over any local key. Never ask for a key in chat.

### 3.4 Git (lead only)
```bash
git fetch origin Mcbt5s-Backup-2
git log --format='%h %an %s' HEAD..FETCH_HEAD        # outside commits: read them
git merge --no-edit FETCH_HEAD                        # never rebase, reset or force
# rerun the substep's checks if the merge touched your files
git merge-base --is-ancestor FETCH_HEAD HEAD && git push origin HEAD:refs/heads/Mcbt5s-Backup-2
```
If the push is rejected (another session pushed), repeat the block. Retry network errors after
30 s, 1, 2, 5, 10 min. Commit message: `<Domain>: <what changed> (<leaf id>)`, then a blank line
and the trailers the session's system reminder gives you. Never put a model name anywhere else in
a commit, file or comment. Record outside commits in the queue under `Outside changes seen`; if
they change a W1 leaf's code or spec, re-read and adjust your plan (newer owner text wins).

### 3.5 Queue entry format (append near the top, newest first)
```
### 2026-12-DD — <leaf id> — <short title>
Cause / gap: <what was missing, with file:line>
Change: <what you changed, files>
Evidence: <local|mock|staging|live>. <command> → <result line>; T0 seen failing: <command> → <fail line>
Ruling: <decision> — <why> — <cost if wrong>      (zero or more)
Open: <what remains>. Next action: <exact next step>
```
When a leaf closes, also update its row in `docs/operations/leaf-ledger.md` (status `closed`, note
with evidence) and recompute the W1 line of both wave tables (ledger and queue).

## 4. The W1 leaves, in order

Status at the time of writing (ledger 2026-12-16 plus queue entries up to 2026-12-20). **First
verify each status against the code** — other sessions push often, and some may already be done.
`Lane` says who should do it: **L** = lead, **S** = good subagent task, **G** = gated part.

### Batch A — no spend, no staging (start here; run in parallel through subagents)

| # | Leaf | What is missing | Done when | Lane |
|---|---|---|---|---|
| A1 | **D08.8.2** Differential test `just-bash-compat.test.ts` | A test that runs every case in `tests/fixtures/shell-compat/cases.json` through the just-bash shell (`workers/agents/src/script-engine/just-bash-shell.ts`) and compares to the expected output recorded in the fixture (generated by `scripts/gen-shell-compat.mjs` from the Dockerfile's real bash). Also closes **D08.8.1** (the corpus gets its consumer). | Test exists, runs in the agents suite, every case either matches or is listed in a checked-in `known-differences` list with a reason per case, and the count of known differences is asserted (ratchet: it may only go down). | S |
| A2 | **D08.8.5** pip dependency cache | `workers/agents/src/script-engine/prebuilt/code-exec.ts` Python harness creates no venv keyed by deps. | T0: two runs with the same deps in any order reuse one venv key (sorted, normalised names + versions); different deps get a different key; the key is filesystem-safe; the cache is per container. Then implement. | S |
| A3 | **D08.8.4** AST classifier false escalations | `execution-ladder.ts` AST classifier passes 30/30 but 45 corpus commands make the parser throw, so they escalate falsely. | Run the classifier over the A1 corpus; list the 45 throws; fix the parse (or a safe fallback that classifies without escalating when the command is in the tier-1 safe set); metric from the spec's D08.M* text met; a test asserts the throw count (ratchet). | S (after A1) |
| A4 | **D06.8.14** legacy `/run` returns 410 | Route was removed but now falls through (404 or other). | T0: request to legacy `/run` returns `410` with a JSON body naming the replacement route; `computeLlmCostUsd` and `privateLoraInferenceInput` have no references (`grep -rn` returns nothing outside tests that assert their absence). | S |
| A5 | **D06.8.15** leftover Anthropic key plumbing | `grounded_answer` is gone but `workers/agents/src/index.ts` still threads an Anthropic `apiKey` in about three places (grep `ANTHROPIC`). | T0 "no key needed": the agents worker starts and runs a mocked web-grounded call with no `ANTHROPIC_*` env; plumbing removed; typecheck green. Check `wrangler*.toml` / secret sync lists too, but **do not delete remote secrets** (gate); just stop reading them and record it. | S |
| A6 | **D06.8.17** fault-injection suite gaps | Record `docs/quality/components/D06/D06-B5-fault-injection-replay.md` lists three unmapped cases: T1 100k slice bound, T1 40 s 502 card, T0 60-op auto-disclosure. | Each case has a test in `workers/agents/src/script-engine/fault-injection-replay.test.ts` (or a sibling), seen failing first where behaviour was missing; the record's table updated. | S |
| A7 | **D06.8.11** message-layout gate | Prefix layout T0 is green but the `REASONER_MESSAGE_LAYOUT` gate does not exist. | Read the spec text first (grep `REASONER_MESSAGE_LAYOUT` and `D06.M2`). Add the flag (default per spec; staging on, production unchanged), with T0 for both layouts. The staging cached-share ≥ 60 % check goes to Batch B. **Careful:** `reasoner.ts` was changed on 2026-12-20 (mid-run transcript compaction, 64k per-call ceiling, `b435ad186`); read those changes and their tests before editing. | L (touches `reasoner.ts`; only one agent may own it) |
| A8 | **D10.8.6** plan admission for automation runs | Automation / scheduled runs dispatch without reserve-before-dispatch against the plan. Spec pairs it with D09.8.11. | T0: a scheduled run whose plan window is exhausted is refused before dispatch with the billing reason; a run within allowance holds a reservation and settles it; no double reserve when the run's first model call also reserves. Find the dispatch path with `grep -rn "dispatch" workers/agents/src | grep -i -E "schedul|automation|routine"`. | L or S (owns billing + scheduler files; nobody else touches them meanwhile) |
| A9 | **D10.8.10** `resolvePayer` seam | Chat-payer seam not wired; needs a bot-owner source; guest model/fallback and price/balance reply. | Read spec D10.M* text on payer first. T0: guest chat on an owner's bot bills the owner's plan; a guest with no allowed payer gets the spec's price/balance reply, not a raw error; the fallback model is the plan's default. If D04 groups data is missing, implement the solo-owner path and record the group path as Open (not Blocked). | L |

Order: start A1, A2, A4, A5, A6 as five subagents at once (disjoint files, check §5.2). Do A7
yourself meanwhile. Start A3 after A1 lands. Do A8 and A9 after A7, one at a time.

### Batch B — staging checks (after Batch A pieces they depend on are pushed and deployed)

Each is a small live or staging run. Reserve spend first (§2). At most two at once.

| # | Leaf | Run | Done when |
|---|---|---|---|
| B1 | **D06.8.11** | Staging, layout flag on: 10-step tiny run; read cached tokens from usage (`D06.8.3` captured them). | Cached share ≥ 60 % on calls 3+ (D06-B1/B2), numbers in the queue, labelled staging. If below, record the measured number and the cause; leaf stays partial. |
| B2 | **D08.8.9** | Staging: one run with two Bash calls, `cd /tmp/x && export A=1`, then `pwd; echo $A`. | Second call prints the first call's cwd and env. The 2026-12-11 failure is re-run and its cause recorded. |
| B3 | **D08.8.3** NPR6 proof | First settle the dangling reservation `npr6-item9-staging-2026-12-11` in the spend ledger (a settlement line with the real cost, or `0` with reason "never dispatched" if the receipt shows none). Then the NPR6 staging proof per the spec text. | Proof recorded. The production flag (NPR7) and **D08.8.10** retirement stay `Blocked: owner flips JUST_BASH_ENABLED in production after a clean week`. |
| B4 | **D10.8.9** | Staging only: turn the composed-limits flag on in staging, set a tiny bot daily cap, run twice. | Second run refused with the cap reason; production flag untouched (assert it in the queue entry). |
| B5 | **D10.8.11** | Staging shadow run of credit windows (5 h / day / week). | Shadow decisions logged next to real admissions for at least 10 calls; mismatches listed; no user-visible refusal from shadow mode. |
| B6 | **D10.8.12** | Staging T2-3: usage page shows one unit with per-bot and per-chat rows. Playwright screenshot of the usage page (deviceScaleFactor 1, saved under `docs/quality/evidence/`). | Totals on the page equal the billing API's numbers for the same account. |
| B7 | **D06.8.13** tool-choice bench | `scripts/glm-tool-choice-bench.mjs` over `tests/eval-datasets/tool-choice-v1.jsonl` (60 tasks) via the GitHub Actions capture path. Estimate cost first: 60 tiny tasks ≈ a few cents; reserve it. | Pass rate recorded with the run id; leaf closed if the spec's threshold is met, else partial with the number. |
| B8 | **D08.8.6** roster T3 | n=10 live roster tool-name runs. | 10/10 call the real tool names, or the failures and the brief wording fix are recorded. |
| B9 | **D08b.8.8** browser benchmarks B5 then B2 | `browser-use` is not installed. Try `pip install browser-use` in a venv in this container (public registry). If it installs, run B5 locally against the fixture site (`D08b.8.4`), then B2. If it can't run here, add a staging-only GitHub Actions workflow that runs it. | Results recorded; spend logged. Two failed routes → `Blocked` with both routes written down. |
| B10 | Re-run Tess's failing case | The 2026-12-20 mid-run compaction (`b435ad186`) is meant to fix `reasoner_fixed_prompt_exceeds_context_budget`. Re-run a long many-tool-call task on staging with a test bot. | No budget error; the model is told about compaction; result recorded in the D06.M2.6 queue entry. |

### Batch C — close W1

1. Re-run every W1 leaf's tests together; update every W1 row in the ledger.
2. W1 is done when every leaf is `closed` or `blocked` behind a §2 hard gate with a resume
   condition. Expected gated leftovers: D08.8.3 NPR7 production flag, D08.8.10.
3. Write a final W1 checkpoint in the queue: closed leaves with commits, blocked leaves with resume
   conditions, spend total, pre-existing failures.
4. Apply the queue's readiness review (`#before-stopping-for-blockers`), move `CLAUDE.md`
   *Current task* to the next ready plan (W2 per spec §12.1, or the Live plan UI at LP9 as
   CLAUDE.md says "resumes after W1"), commit, push, and keep going.

## 5. Delegating to Haiku 5.5 subagents

### 5.1 How to start one
Use the Agent tool with `subagent_type: "general-purpose"`, `model: "haiku"`, and
`isolation: "worktree"` (each gets its own checkout). Run up to six at once in the background; you
will be notified when each finishes. Do not wait idly: work on your own leaf meanwhile.

### 5.2 Before starting a batch
Write a file-ownership table in the queue checkpoint: subagent → leaf → paths it may change.
No path may appear twice. Shared files are **lead-only**: the queue, ledger, `CLAUDE.md`,
`AGENTS.md`, `docs/quality/defects.jsonl`, `docs/quality/spend-ledger.jsonl`, inventories,
`routes.json`, `pnpm-lock.yaml`, `package.json` files, `wrangler*.toml`. If a subagent needs one
changed, it says so in its report and you make the change.

Suggested ownership for Batch A:
- A1: `workers/agents/src/script-engine/just-bash-compat.test.ts` (new),
  `tests/fixtures/shell-compat/**`, `scripts/gen-shell-compat.mjs`.
- A2: `workers/agents/src/script-engine/prebuilt/code-exec.ts` and its tests.
- A4: the legacy route handler file(s) and a new test (find with `grep -rn '"/run"' workers/agents/src`),
  plus files that reference `computeLlmCostUsd` / `privateLoraInferenceInput`.
- A5: `workers/agents/src/index.ts` **only the Anthropic key lines**, and a new no-key test. If A4
  also needs `index.ts`, run A4 and A5 one after the other, not together.
- A6: `workers/agents/src/script-engine/fault-injection-replay.test.ts` and the code paths it needs
  (list them before starting; if they overlap `reasoner.ts`, A6 waits for A7).

### 5.3 The brief (copy this template, fill every `<>`)

```
You are a subagent working for the lead on Naelao, repo checked out in your worktree.
Model rules: you are Haiku 5.5; be literal and careful; read before you edit.

TASK: <leaf id> — <title>.
SPEC: run `grep -n "<search words>" docs/specs/naelao-master-spec.md` and read that section and
the module text it points to. Component record (if any): <path>.
CURRENT STATE: <what exists, with file paths, from the ledger note and your own check>.
DONE WHEN: <the "Done when" text from the W1 prompt §4, copied in full>.

YOU MAY CHANGE ONLY: <paths>. If you need any other file changed, stop and say which and why in
your report. Never edit the queue, ledger, CLAUDE.md, AGENTS.md, defects, spend ledger, lockfile,
package.json or wrangler files.

STEPS:
1. pnpm install --frozen-lockfile; pnpm --filter "./packages/*" build.
2. Read the files you will change and their callers (grep for callers).
3. Write the test(s). Run them. Confirm they FAIL. Save the exact command and fail line.
4. Make the smallest code change that makes them pass. Run them. Save the pass line.
5. Run `pnpm exec tsc --noEmit` and the full vitest suite of the worker/package you touched.
   For any failure, stash your change and rerun to see if it is pre-existing.
6. Commit in your worktree with a message `<Domain>: <what> (<leaf id>)`. Do NOT push.

NEVER: push, deploy, call a live model, touch staging, print secrets, skip or loosen tests,
change files outside your list, or invent results.

REPORT (your final message, in this exact shape):
- Leaf: <id>
- Branch/worktree and commit hash(es):
- Files changed:
- T0 seen failing: <command> → <line>
- After change: <command> → <line>
- tsc: <result>; full suite: <N passed, M failed; list failures and whether pre-existing>
- Rulings you made: <decision — why — cost if wrong>
- Open / not done: <list>
- Files outside your list that need a change (lead does it): <list or none>
```

### 5.4 When a subagent reports
1. Read its report. If it says "not done" or lists out-of-scope files, decide: finish it yourself,
   or send it a follow-up with SendMessage (same agent keeps its context).
2. Bring its commit into your checkout: `git fetch <worktree path> <branch>` or
   `git cherry-pick <hash>` from the worktree branch. Apply **one** subagent's work at a time.
3. Review the diff yourself (`git show <hash>`): only owned files changed? Tests actually assert
   the behaviour? No skipped tests? No secrets?
4. Rerun its tests, the worker's `tsc` and the worker suite **in your checkout**. Its own run does
   not count as evidence.
5. Commit (if cherry-picked, amend the message trailers), push (§3.4), write the queue entry with
   the subagent's assignment and result, update the ledger row.
6. If two patches conflict, land the first, then send the second subagent a message to rebase its
   work on the new tip (or redo it yourself).

### 5.5 Subagents and spend
Batch A subagents are model-free. For Batch B, only the lead dispatches staging deploys and writes
the spend ledger. A subagent may prepare a live-run script and its expected cost; the lead reserves
the spend, runs it (or lets at most two subagents run it at once after the reservation is written),
then settles.

## 6. If something goes wrong

- **A test you didn't touch fails after a merge:** check whether the outside commit broke it
  (`git log -3 -- <file>`). If yes, it is pre-existing for you; record it. Don't fix other sessions'
  work unless it blocks a W1 leaf; if it does, fix it as its own substep with a defect entry.
- **Typecheck fails in a package you did not touch:** rebuild packages
  (`pnpm --filter "./packages/*" build`) and retry once before investigating.
- **Staging returns 5xx:** read the Worker's logs via the staging diagnostic routes or a
  read-only GitHub Actions workflow; record the request id. One retry, then move to another leaf
  and come back.
- **Disk full:** delete `node_modules/.cache`, old worktrees you created (`git worktree list`, then
  `git worktree remove` only for ones you made and whose commits are landed), and build outputs.
- **Context getting long:** before it is summarised, make sure the queue checkpoint names the
  exact next action, so you (or a fresh session) can resume from the queue alone.

## 7. Finish line

You end only when §4 Batch C is done and the next plan has been started, or when every remaining
item is behind a §2 hard gate with its resume condition written in the queue. Your last message
lists: leaves closed (with commits), leaves blocked (with resume conditions), live spend total,
pre-existing failures, and where CLAUDE.md's *Current task* now points.
