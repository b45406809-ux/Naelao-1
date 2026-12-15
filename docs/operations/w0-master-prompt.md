# W0 Lab — run-to-done prompt

Owner request, 2026-12-13 (rewritten after the first run stopped too often). Say **"run the W0
master prompt"** in this repo, or paste everything below the line into a fresh session.

---

## 0. How to run this prompt (read first, obey always)

You are finishing Wave 0 of Naelao **by yourself**. The owner is not available for routine
decisions, and their answer to any question you could ask is already known:
**"do what you think is best, record why, and keep going."**

1. **Never end your turn while ready work exists.** A commit, a push, a green test, a checkpoint,
   a status summary or a finished item is never a reason to stop. Go straight to the next item.
2. **Never ask the owner.** For every choice, pick the best option, record it in the queue as
   `Ruling: <decision> — <why> — <cost if wrong>`, and continue.
3. **Waiting is not stopping.** While CI, a deploy or a staging run is in progress, start the wait
   in the background (`run_in_background` or a single bounded `until` loop) and work on the next
   independent item. Never end the turn to wait. Never use repeating monitors that echo the same
   status line.
4. **"Blocked" is for hard gates only** (§2 list). Anything you can unblock by writing code, a
   driver, a workflow, a test fixture or a diagnostic is **work, not a blocker**. Before you write
   `Blocked:`, try at least two concrete workarounds and record them.
5. **Commit everything.** No uncommitted or untracked files at any point you might stop. A Stop
   hook enforces this.
6. **Finish line:** you end only when §6's "W0 done" checks all pass, or every remaining item is
   behind a §2 hard gate with its resume condition written down. Then move CLAUDE.md's *Current
   task* to W1 and **keep going on W1** per the queue; don't hand back to the owner.

## 1. Source of truth

- [Master spec](../specs/naelao-master-spec.md) is the bible for **what** to build: §12.1 W0 row,
  §2.10 (closed), §2.11 (Component Record), §3.3–3.4 (spend, fixtures), §4.1–4.5 (lab, seed,
  drivers, journeys), §6.1 (scoreboard), N1–N12.
- The spec does not limit **how** you get there. If a spec rule seems to stop progress (for example
  a host, a tool, or an order of steps), read it as describing the required outcome, then reach that
  outcome by any route inside §2. Record the route as a Ruling.
- Where this prompt and the spec disagree on what must exist, the spec wins. Where they disagree
  on authority to act, this prompt's §2 wins (owner amendment).

## 2. Authority

**Granted (owner, 2026-12-12 and 2026-12-13):**

- Staging deploys by pushing to `Mcbt5s-Backup-2` (runs `deploy.yml`), and staging-only
  `workflow_dispatch` runs of `deploy.yml` (including `sync_secrets`) and of any `qa-*-staging`
  workflow. You may **add new staging-only, read-only or QA-seed workflows** under
  `.github/workflows/` when the runtime can't reach something directly.
- Browser (Playwright, pre-installed) on `https://naelao-shell-staging.pages.dev`: sign up through
  the real UI with `qa+<suite>-<UTC>-<n>@example.com` (fallback `@example.invalid`); no email
  verification. Passwords only in gitignored `.env.qa-accounts` / `.qa-storage-state/`.
- Mail sink: `qa-mail-sink@example.invalid`.
- Live model calls on staging through GLM 5.3 Flash (`openrouter/z-ai/glm-5.3-flash`, cheapest
  provider routing), tiny prompts, total ≤ **$10** for the session (N6), logged in
  `docs/quality/spend-ledger.jsonl`. The staging Workers already hold the OpenRouter key (synced by
  `deploy.yml` run `46844064551`), and GitHub Actions has `secrets.OPENROUTER_API_KEY` for
  workflow-side captures.
- Code changes to any worker, the shell, tests and scripts needed to make W0 work, including bug
  fixes found along the way (defects register first).
- No pull requests: commit and push verified work straight to the default branch.

**Hard gates (the only legitimate blockers):** production deploys, `deploy-prod.yml`, rollout
flags, `QA_SEED_ENABLED` outside staging, manual or destructive migrations, purchases or plan
upgrades, outward messages or posts to real people, printing or committing secrets, the owner's
name or email in any outside request, spend above $10, T3 runs outside the GLM rule.

## 3. Facts verified 2026-12-13 (use them, don't re-derive)

- **Staging API from this runtime:** `api.staging.naelao.com` fails through the proxy, but
  `https://naelao-router-staging.crzzphillip.workers.dev` answers (`/health` 200). Use it as the
  API base for the seed client and any API check. GitHub Actions runners can reach both.
- **Shell:** `https://naelao-shell-staging.pages.dev` works in Playwright; it calls the API
  same-origin.
- **Accounts (IDs only; credentials in `.env.qa-accounts`):** owner A suite `w0-signup`
  (`.qa-storage-state/w0-signup-20261213T193625Z-1.json`), owner B suite `w0-owner-b`
  (`.qa-storage-state/w0-owner-b-20261213T194000Z-1.json`, env label `OWNER_B`). Space
  `c03d87a4-1165-403d-bd2a-76c7d07e713b`.
- **Drivers:** `scripts/qa/browser/signup.mjs`, `scripts/qa/browser/journey-j01.mjs` (reply check
  waits for settled text and treats run-start failures as failures), `qa-accounts.mjs` (+7 tests).
  Load Playwright with `createRequire(import.meta.url)("playwright")`.
- **Worker tests:** build shared packages first (`pnpm --filter "./packages/*" build`), then
  `cd workers/<w> && pnpm exec vitest run <file>`. Root suites:
  `pnpm exec vitest run --config tests/vitest.config.ts unit/<file>`.
- **CI:** only push CI runs. Two lanes are red outside W0 (`data-erasure-records`,
  `model-benchmarks-and-effort`); leave them alone unless a W0 change touches them.
- **D-056 (S2, open):** every owner chat on staging fails before dispatch with
  `503 group_authority_unavailable`. The agent's call
  `POST /internal/spaces/:id/sessions/:sid/group-workspace-authority` gets a downstream **404 with no
  SpaceDO route marker** (stage `space_do_runtime_marker_probe_missing`). The same route passes
  34/34 locally, including the solo-chat case, so the cause is staging-runtime only. The shell
  now shows the real reason (`ad238ef4f`).

## 4. Work items, in order

Each item: implement → local checks → commit + push → staging evidence where the item needs it →
§12.2 checkpoint at the top of `docs/operations/implementation-queue.md` → update the leaf's
Component Record in `docs/quality/components/W0/` → next item. Run items in parallel when their
files don't overlap.

### A. Fix D-056 (J01 must get a real reply) — highest priority

1. Capture the Spaces Worker side of one failing request: add (or extend) a staging-only `qa-*`
   workflow that runs `wrangler tail` on **`naelao-spaces-staging`** (not only agents) for ~180 s,
   filtered to the authority route and the request id, and records status, the stage header and
   whether the DO was reached. Dispatch it, then send one J01 message inside the window.
2. If the tail is not conclusive, add **safe staging diagnostics** in code: a stage header and a
   structured log at each layer the request crosses (Spaces Hono route entry, `spaceDoStub` id
   derivation, `forwardToSpaceDO`, DO `fetch` entry before any guard). No message bodies or
   secrets in logs. Deploy by push and repeat step 1.
3. Likely suspects to check against the evidence: the DO id derived by `spaceDoStub(spaceId,
   tenantId)` differing from the one that holds the chat (wrong tenant header → empty DO → the
   empty DO's code path); a different `SPACES_WORKER` binding target for the agents staging env;
   an older Worker version still serving. Check `workers/agents/wrangler.toml` staging service
   bindings and the tenant id the agent sends.
4. Fix the root cause, add a regression test that fails before and passes after, deploy, run J01,
   and confirm a real assistant reply. Log the spend. Close D-056 with evidence.

### B. W0.2 seed client, staging-live

Run `scripts/qa/seed/seed-public-api.mjs` against the workers.dev API base, signed in as owner A
(get the session from the stored browser state or by logging in through the API). Find the
product id from the shell's own network calls if it is not documented, and write it down. Capture
create and exact-cleanup receipts. Add invitations and groups now that owner B and the mail sink
exist. If the router truly refuses the workers.dev host, run the seed from a staging-only GitHub
workflow instead.

### C. W0.3 staging seed receipts

Run the private-chat foreground tick (merged in `df8644761`) once on staging and capture its receipt.
Capture exact unseed receipts. Build the Workspace/Knowledge bulk file writer the spec asks for
(§4.4), with local tests, then one staging receipt.

### D. W0.4 fixtures and W0.5 spend ledger

- OpenRouter recorded provider fixtures (`providers/openrouter/*`): capture them with one tiny GLM
  call per case from a staging-only workflow that uses `secrets.OPENROUTER_API_KEY` (masked) or
  from the staging app. Redact before committing. Log each call in the ledger.
- Wire the spend ledger to the app's usage rows for live runs and prove it with one staging run.
- MSC import: if the licence can't be confirmed from a primary source, implement the importer
  against a synthetic MSC-shaped fixture so the code path is tested, and keep only the real-data
  import behind a Ruling. That closes the code, not the licence.

### E. W0.8 journey runner, J01–J15

Give every journey in `journeys.json` a machine-readable action schema, and build a staging-live
adapter for each one that the UI supports today (the J01 driver is the pattern). A journey whose
feature doesn't exist yet is recorded as a defect or a later-wave dependency, not left as prose.
Run the suite on staging and record pass/fail per journey in the scoreboard. Any failure → defect
register → fix it if it belongs to W0, or record the owning wave.

### F. Close the leaves

For each W0 leaf, finish its Component Record (§2.11) with evidence labels (N12), and mark it closed
under §2.10. Regenerate the scoreboard and inventory; run `quality-validate.mjs` and
`quality-inventory.mjs --check`.

## 5. Rules you must keep (short form)

N1 fetch then push to `HEAD:refs/heads/Mcbt5s-Backup-2` only when the fetched tip is an ancestor;
no force, reset or clean. N2 one verified substep = one commit + push + checkpoint. N8 never skip
or weaken a test. N9 no model identifiers in commits or code comments. N10 extend existing
registers only. N12 label evidence mock, local or staging-live. Driver lessons in §4.3 (composer
pill, hydration wait, run-still-going signals). Artifacts under `artifacts/e2e/<suite>/<UTC>/`
(gitignored). Lead-only git when subagents are used. Commit trailers follow the session's current
attribution reminder.

## 6. "W0 done" checks

- Every W0 leaf (W0.1–W0.8) has a Component Record marked closed with staging-live evidence where
  the spec requires it, or a hard-gate `Blocked:` (§2) with a resume condition.
- J01 passes on staging with a real reply; D-056 closed.
- Seed and exact-cleanup receipts on staging exist for W0.2 and W0.3.
- `node infra/scripts/quality-validate.mjs` and `quality-inventory.mjs --check` exit 0.
- No uncommitted or untracked files; the last checkpoint commit is on `origin/Mcbt5s-Backup-2`.

Then point CLAUDE.md *Current task* at the next W1 leaf from the queue and continue with W1.
