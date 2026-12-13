# W0 Lab — master prompt to finish Wave 0

Owner request, 2026-12-13. Paste everything below the line into a fresh session, or say
**"run the W0 master prompt"** in this repo.

The [master spec](../specs/naelao-master-spec.md) is the bible. This prompt only orders the work
and records the owner's authorizations. Where this prompt and the spec disagree, the spec wins,
except for the one owner amendment named in §2 (signup address domain). Record any other
difference as a Ruling.

---

## 1. Goal

Close Wave 0 (spec §12.1 row "W0 Lab") so that every W0 leaf is **closed** under spec §2.10 or
carries a specific, evidence-backed `Blocked:` with an exact resume condition. W0 covers:

- seed tooling (§4.4)
- fixture generators (§3.4)
- the spend ledger (§3.3.7)
- the Component Record template (§2.11)
- the scoreboard generator (§6.1)
- the journey runner extending `journeys.json` (§4.5)
- the CI job that fails if any production config enables `QA_SEED_ENABLED`

Do not start W1, W2 or Wave 3 work in this run. When W0 is done, point CLAUDE.md's *Current task*
at the next W1 leaf and stop.

Work without pauses. Don't stop after each commit or ask about routine engineering decisions.
Read, implement, test, checkpoint, and continue. If one task hits a real gate, record it and
move to the next independent task (spec N11, Part 9).

## 2. Owner authorizations for this run

These are granted by the owner on 2026-12-13, on top of earlier standing authorizations:

1. **Browser signup on staging.** You may open Chromium (Playwright, pre-installed; do not
   reinstall) and create throwaway accounts through the **real signup UI** at
   `https://naelao-shell-staging.pages.dev`.
2. **Signup addresses use `@example.com`.** Use `qa+<suite>-<UTC timestamp>-<n>@example.com`.
   This amends spec §4.2, which names `@naelao.com`. Record it as
   `Ruling: QA signup addresses use @example.com — owner instruction 2026-12-13 — cost if wrong:
   addresses must be regenerated`. These are dummy addresses, not real mailboxes, so **do not
   verify email**. Spec §4.2 already says the verification banner blocks nothing; if it does block
   something, that is a defect: record it in `docs/quality/defects.jsonl`, don't work around it.
   If signup rejects `example.com`, record the exact error as evidence. Then fall back to the
   already-approved reserved domain `@example.invalid` (owner input 2026-12-12) and record that
   Ruling too. Never use a real domain or a real mailbox.
3. **Passwords** are strong and random, generated per account. They live only in a gitignored
   local file, `.env.qa-accounts` (covered by `.env.*`), never in commits, logs, screenshots,
   checkpoints or chat.
4. **Mail sink** for any flow that sends mail (invitations): `qa-mail-sink@example.invalid`.
5. **Second staging owner.** Create it by browser signup under item 2. That resolves the
   "approved second staging owner" blocker recorded in the queue for groups and cross-owner
   acceptance.
6. **Staging only, normal path.** Deploy only by pushing to `Mcbt5s-Backup-2`, which runs the
   existing `deploy.yml` staging workflow. Reuse the existing approved QA Space where one is named.
7. **No pull requests.** Commit and push every verified substep directly to the default branch
   (`git push origin HEAD:refs/heads/Mcbt5s-Backup-2`). Don't open PRs and don't wait for reviews.
   If you find unmerged work on another branch that belongs to W0, merge it into the default branch
   yourself: resolve conflicts, rerun the affected checks, then push. All open work was landed on the
   default branch on 2026-12-13 (§4).

Still forbidden (spec N3, N4, N6, N7, Part 9.3):

- production deploys, `deploy-prod.yml`, and rollout flags
- manual or destructive migrations
- purchases and paid plan upgrades
- outward messages or posts, and contacting real people
- printing or committing secrets
- putting the owner's name or email into any request to an outside service
- live model spend beyond the configured ceiling

No OpenRouter key is held in this runtime; don't ask for one in chat.

## 3. Rules from the spec that apply every step

- **N1 / branch.** Fetch `origin/Mcbt5s-Backup-2` first. Push with
  `git push origin HEAD:refs/heads/Mcbt5s-Backup-2` only after confirming the fetched tip is an
  ancestor. Never force-push, reset or clean.
- **N2 / checkpoints.** One substep = one commit = one push = one queue checkpoint in the §12.2
  format, placed at the top of `docs/operations/implementation-queue.md`.
- **N8.** Never skip, disable or weaken a test to get green.
- **N9.** No model identifiers in commits, PR text or code comments.
- **N10.** Extend existing registers only: `defects.jsonl`, `journeys.json`, `capabilities.json`,
  `comparators.json`, `inventory/*.json`. Validate with `node infra/scripts/quality-validate.mjs`.
  After any source line shift, run `node infra/scripts/quality-inventory.mjs` and confirm `--check`
  exits 0.
- **N12.** Label every piece of evidence `mock`, `local`, `staging-live` or `production-live`.
  Never present mock or local evidence as live.
- **N5 / N6 and Part 3.**
  - Default to T0/T1.
  - T2 journeys on staging may cause incidental model calls inside the app (free-plan default
    model). Keep prompts tiny.
  - Log each live run in `docs/quality/spend-ledger.jsonl` using the app's own usage rows as the
    cost source.
  - Stop live work at the ledger's remaining allocation or this session's ceiling (default $10,
    spec N6), whichever is lower, and record a blocker.
  - No T3 runs in W0.
- **Driver lessons (§4.3) are mandatory:**
  - Use the composer pill `getByRole('button', { name: 'Message', exact: true })`, then fill
    `textarea:visible`.
  - Read the DOM with one `page.evaluate`.
  - Wait for hydration before submitting.
  - Use the run-still-going signals in §4.3.
  - Log every approval card.
- **§4.1 artifacts.** Save trace, screenshots (deviceScaleFactor 1), console and network logs, and
  run/session IDs under `artifacts/e2e/<suite>/<timestamp>/`. Summarise them in the Component
  Record; never commit raw artifacts.
- **§4.2 isolation.** Use one browser context per persona, and save `storageState` right after
  signup or login to a gitignored path. A plan limit you hit is correct behaviour: record it,
  don't bypass it.
- **Subagents (Part 8).** The lead owns git, deploys, secrets and registers. Subagents work
  read-only or on disjoint file sets and return patches.

## 4. Where W0 stands (verified 2026-12-13 at `af8387302`)

Read these before acting; compare with the code before repeating any step:

- The queue entries "W0 closeout — §12.1 explicit blockers accepted (2026-12-07)" and
  "Blocked W0 items and resume conditions".
- The W0.1–W0.8 checkpoints.
- `docs/operations/w0-private-staging-seed-smoke.md` (staging Billing and Artifact receipts).

| W0 leaf | Built | Still open |
|---|---|---|
| W0.1 CI guard against `QA_SEED_ENABLED` in production | `infra/scripts/validate_wrangler_env_isolation.py` + test, run in `ci.yml` | Component Record and closure |
| W0.2 Public-API seed client | `scripts/qa/seed/seed-public-api.mjs` (Space, private Bot, owner chat, artifact, exact cleanup), 12/12 local | **No staging-live run.** Invitations and groups were blocked on mail sink and second owner; both inputs now exist (§2) |
| W0.3 Staging seed routes | Auth seed-org, Billing usage rows, Spaces messages and scheduled jobs, Agents scheduled-job runs, Artifact R2. Migrations 0321–0324. Shared admission `@naelao/http` `verifyQaSeedRequest`. Private in-worker runner `workers/spaces/src/qa-seed-private-runner.ts` | Staging receipts are incomplete: prepare tick ran; observe showed one isolated Space; Billing/Artifact receipt from run `49070113223`. The private-chat foreground operation is merged (former PR #109, `df8644761`) but its one staging tick has not run. Exact unseed receipts are not captured. Workspace/Knowledge bulk file writer not built |
| W0.4 Fixture generators | long-history, company, i18n, attacks, channels, LongMemEval importer | MSC import (licence unverified). Recorded OpenRouter provider fixtures (`providers/openrouter/*`) need one T3 capture: blocked on key |
| W0.5 Spend ledger | `scripts/qa/spend-ledger.mjs` + tests, allocations | Live-call integration blocked on OpenRouter key |
| W0.6 Component Record template | `docs/quality/components/TEMPLATE.md` | — |
| W0.7 Scoreboard generator | `scripts/qa/generate-scoreboard.mjs`, `docs/quality/scoreboard.md` | — |
| W0.8 Journey runner | `scripts/qa/run-journeys.mjs`, J12.2–J12.4 local adapters | J12.1 action effects. **J01–J15 are mostly prose:** no machine-readable action schemas and no staging-live adapter |
| Gitignore for §4.1 artifacts | — | `artifacts/` is **not** gitignored yet |

Other open items:

- The root CI suite is red only on two lanes outside W0: `data-erasure-records` (owner
  classification pending) and `model-benchmarks-and-effort` (needs a spend-gated GLM eval). Leave
  them Blocked. Don't loosen them.
- All recent open work is on the default branch: PR #109 (W0 foreground smoke) merged by the
  owner; #108 (W0 staging receipts), #104 (spec cost ideas), #99/#100/#101 (context-cost routing
  WP6/WP4/WP2) and #110 (W2 D01 auth, its own open items still open) merged on 2026-12-13.
  Left unmerged on purpose: #92 (marked "do not merge"), #27–#33 and #83 (September branches with
  no shared history), and #2–#4 (they target other branches). Don't merge those.
- Push-triggered CI on `Mcbt5s-Backup-2` is the only CI that runs.

## 5. Work order

Do these in order. Each numbered item is one or more substeps with its own commit, push and
checkpoint.

1. **Recover.** Fetch, check the working tree, read the queue top and the sources in §4. Run
   `gh run list --branch Mcbt5s-Backup-2 --limit 6` and record exact CI and deploy outcomes for
   the tip. Inspect outside commits since `96d018713` and integrate them under CLAUDE.md rule 4.

2. **Lab hygiene (T0).**
   - Add `artifacts/` and the Playwright `storageState` directory to `.gitignore`.
   - Add a `.env.qa-accounts.example` documenting the variable names, with no values.
   - Checks: `git check-ignore` on a sample path; `git diff --check`.

3. **Browser signup driver (T0, then T2).**
   - Add `scripts/qa/browser/signup.mjs` (dependency-free, apart from the pre-installed
     `playwright`). It must:
     - create N accounts through the real signup UI;
     - wait for hydration;
     - skip email verification;
     - write credentials to `.env.qa-accounts`;
     - save one `storageState` per account;
     - save §4.1 artifacts;
     - never print passwords.
   - Add a local unit test for the address generator and secret redaction.
   - Then create **owner A** (primary QA) and **owner B** (second staging owner) on staging. Record
     the account IDs, never the passwords.
   - **Evidence:** staging-live.

4. **W0.2 live seed receipt (T2).** Run `seed-public-api.mjs` against staging as owner A for the
   `fresh` profile. Capture the seed receipt: Space, private Bot, owner chat, artifact. Then run
   the exact cleanup and capture its receipt. Replay both and confirm idempotence: no duplicate
   rows, and zero deletions on the second unseed.

5. **W0.2 invitations.**
   - Implement invite seeding in the public-API client with idempotency and reconciliation: list
     before create; on a lost response, reconcile by listing.
   - Unseed by revoking. Invitation mail goes to `qa-mail-sink@example.invalid`.
   - Add T0 tests, then one staging-live receipt.
   - Then invite owner B's `@example.com` address and accept in B's own browser context, if the
     product accepts in-app. If acceptance needs the email link, record that as the remaining
     resume condition.

6. **W0.2 groups (cross-owner).**
   - Batch-safe create, invite, accept and unseed: A hosts a group and invites B's bot read-only.
   - T0 tests first, then one staging-live receipt.
   - Verify B's private chat is invisible to A.
   - Record any isolation failure as an S0/S1 defect; never work around it.

7. **W0.3 staging seed receipts.**
   - Use only existing guarded paths: the staging-only in-worker runner, the existing `qa-*`
     staging workflows, and the internal routes as reached by those workers.
   - Never mint internal tokens from secrets you hold locally. If a step needs a secret or binding
     this runtime does not have, record `Blocked:` with the exact binding name.
   - **Private-chat foreground smoke (merged as `df8644761`):** verify the staging deploy of the
     current tip (exact SHA from the `Deploy (launch stack)` run, health, and the
     `QA_SEED_SPACES_WORKER` binding). Then run **exactly one** model-free foreground tick against
     the existing approved QA Space. The tick must:
     - select exactly one eligible chat through canonical metadata, and stop without writing if
       there are none or more than one;
     - write one inert insertion;
     - do one batch-scoped deletion;
     - make zero deletions on replay.
     Do not rerun prepare or the Billing/Artifact legs; their receipts are already recorded.

8. **W0.3 Workspace/Knowledge bulk files.**
   - Design a reviewed, batch-aware writer through each owning worker's canonical DAO:
     Knowledge's indexed ingestion and Workspace's checked publication via
     WorkspaceCoordinatorDO. Never write raw R2 or DO state.
   - It must have an exact unseed path and stay behind the §4.4 staging gate (`QA_SEED_ENABLED`,
     `QA_SEED_SECRET`, `orgs.qa_lab = 1`).
   - Add T0 contract tests, including cross-tenant denial and the production-config guard.
     Staging receipt only if the gate is available.

9. **W0.4 fixtures.**
   - MSC: verify its licence and terms from primary sources. Import through
     `import-public-memory.mjs` only if they are compatible with commercial QA use; otherwise keep
     it Blocked with the cited terms. LoCoMo stays excluded (CC BY-NC 4.0).
   - `providers/openrouter/*` recorded responses: keep Blocked on the OpenRouter key, with the
     resume condition "approved key and allocation; capture once per §3.3.6".

10. **W0.8 journey runner.**
    - Convert every J01–J15 case in `docs/quality/journeys.json` from prose to the runner's
      machine-readable action schema (T0; additive schema only). Add any missing fields (§4.5):
      persona, plan, viewport, steps, expected UI, rows, usage rows, max duration, cost class.
    - Then build one **staging-live T2 adapter for J01**: signup, first bot from a template, first
      chat, reply shown. Run it on desktop 1440×900, and on mobile 390×844 if time allows.
    - Model output is not judged in T2; only that a reply arrives and the run ends in a terminal,
      explained state.
    - Record the results in the runner's results schema. Leave every other journey marked with
      its executable status and blocker.

11. **Close W0.**
    - For each leaf W0.1–W0.8, write `docs/quality/components/W0/<leaf>.md` from `TEMPLATE.md`,
      with:
      - the contract;
      - tests as file:line;
      - cost classes used;
      - evidence labels;
      - defects;
      - Rulings;
      - the §2.10 checklist marked honestly.
    - Run `node infra/scripts/quality-validate.mjs`, the QA Node suites
      (`node --test scripts/qa/**/*.test.mjs`), the scoreboard and inventory `--check`, and
      `git diff --check`.
    - Write the W0 closeout checkpoint (§12.2) listing every remaining `Blocked:` item with its
      resume condition.
    - Point CLAUDE.md's *Current task* at the next ready W1 leaf from the queue.

## 6. Gates you will meet, and what to do

| Gate | Action |
|---|---|
| Signup rejects `example.com` | Record evidence, fall back to `@example.invalid` (Ruling), continue |
| Email verification blocks a step | Defect in `defects.jsonl`; continue elsewhere |
| Plan or quota limit reached | Correct behaviour: record it; use another throwaway account only if the suite needs volume (§4.2) |
| Secret or binding absent (`QA_SEED_SECRET`, OpenRouter key) | `Blocked: <action> — <binding name> configured on staging` |
| Unmerged W0 work on another branch | Merge it into the default branch, rerun checks, push; no PR |
| Spend ceiling reached | Stop live work; record a blocker |
| Anything production, migrations, purchases, outward messages | Never; record as Blocked if it would be needed |
| Cross-tenant or private-chat leak observed | S0 defect, stop that journey, record evidence, continue other tasks |

## 7. Finish

End only when every W0 leaf is closed or has a specific, evidence-backed blocker. The final
message is a table with one row per W0 leaf: status (closed / blocked), evidence level, commit,
and the exact resume condition for anything blocked. Then list the accounts created (IDs only)
and the staging receipts captured.
