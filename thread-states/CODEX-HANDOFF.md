# Codex handoff: carry on the naelao work

Written 2027-01-02. Read this file first, then `README.md` in this folder for one file per thread. All commit hashes below were checked against GitHub on 2027-01-02.

## 1. What this is

Naelao is a platform where people and businesses run AI bots that chat, use tools and connected apps, run schedules and answer customers. Until 2027-01-02 it was built by about 30 Claude threads working in parallel. They stopped when their usage ran out. Your job is to continue: land the waiting work on staging, run the live checks each thread still owed, then keep working through the master spec.

- Repository: `b45406809-ux/Naelao-1`. Default branch: `Mcbt5s-Backup-2`.
- Source of truth for what to build: `docs/specs/naelao-master-spec.md`. Progress per item: `docs/operations/leaf-ledger.md` and `docs/operations/implementation-queue.md`.
- Owner rules: `CLAUDE.md` at the repo root (newer than `AGENTS.md`; where they differ, `CLAUDE.md` wins) plus `thread-states/project-memory.md`.

## 2. Rules you must keep

1. **Staging only.** Never run `deploy-prod.yml`, never enable a rollout flag in production, never tag a release that deploys production.
2. **Pushing to `Mcbt5s-Backup-2` deploys staging** (`.github/workflows/deploy.yml`, skipped when only `docs/**` or `*.md` change). Only one staging push at a time. Wait for the deploy and CI to go green before the next.
3. No pull requests (owner rule): merge the work yourself, run the checks, push to the default branch. Unfinished work goes on its own branch marked `wip:`, never on the default branch.
4. No money: buy nothing, no live payments, no outward messages to real people. Test emails go only to the staging test accounts. Live model calls stay small and inside the owner's OpenRouter balance (about $1.50 was left on 2027-01-02).
5. Models go through OpenRouter only, never Cloudflare's models. Tests that call a model use `z-ai/glm-5.3-flash` (see `CLAUDE.md`, "Test model"), or `deepseek/deepseek-v4.1-flash-1214` for direct calls.
6. Use the new UI only (`apps/shell/src/ui`). Never restore old screens.
7. For every change: test, benchmark, optimise, and record before and after numbers.
8. Secrets never go in git or chat. This repository is public.

## 3. Repository map

| Path | What it is |
|---|---|
| `apps/shell` | The product's web app. The new UI is `apps/shell/src/ui` (panels in `ui/panels`, listed in `ui/panels/registry.ts`). |
| `apps/dashboard`, `apps/portal`, `apps/forms`, `apps/sites`, `apps/widget` | Other web front ends (dashboard, customer portal, public forms, sites, chat widget). |
| `workers/agents` | The bot runtime: agent loop, tools, approvals (`src/script-engine/loop.ts`, `src/script-engine/prebuilt/code-exec.ts`), cloud desktop image (`Dockerfile.desktop`). Most behaviour changes land here. |
| `workers/router` | Public API router. |
| `workers/spaces` | Shared Spaces, projects, members. |
| `workers/billing`, `packages/billing-core`, `packages/entitlements` | Plans, credits, usage, `payerTier`. |
| `workers/preview` | App preview worker (new in the last push). |
| `workers/knowledge`, `workers/mcp-hub`, `workers/email`, `workers/workflows`, `workers/synthetics` | Knowledge search, connected apps, email, schedules and workflows, status probes. |
| `packages/*` | Shared libraries (SDK, types, security, tool runtime). |
| `infra/migrations` | D1 migrations, numbered. Latest on default: `0393`. Waiting on the next push: `0394`, `0395`. |
| `infra/release` | `deployment-manifest.json` and `schema-manifest.json` (must list every worker and the required schema version). |
| `infra/scripts` | Release, migration and quality scripts (Python and Node). |
| `scripts/`, `scripts/qa/` | Staging checks and benchmarks. |
| `tests/` | Cross-package and contract tests. |
| `docs/specs`, `docs/operations`, `docs/quality` | Spec, ledger and queue, quality records. |

## 4. Commands

Node 22 or later, pnpm 9.12.0 (`corepack enable`).

```sh
pnpm install --frozen-lockfile
pnpm turbo run build
pnpm --recursive --workspace-concurrency=2 typecheck
pnpm exec vitest run --config vitest.workspace.ts          # package and worker unit tests
pnpm exec vitest run --config tests/vitest.config.ts       # cross-package tests
pnpm --dir apps/shell exec vitest run --config vitest.config.ts
pnpm exec vitest run --config workers/router/vitest.config.ts
pnpm test:conformance
node --test infra/scripts/*.test.mjs scripts/qa/*.test.mjs scripts/qa/seed/*.test.mjs scripts/qa/browser/*.test.mjs
python3 -m unittest discover -s infra/scripts -p "test_*.py"   # infra Python tests
python3 infra/scripts/migration_lint.py
node infra/scripts/quality-inventory.mjs --check           # fails after most merges; regenerate without --check and commit
node scripts/qa/generate-scoreboard.mjs --check
pnpm exec biome lint . --only=security --max-diagnostics=0
```

A single worker: `pnpm --dir workers/agents exec vitest run`, `pnpm --dir workers/agents exec tsc --noEmit`.

If a merge conflicts in the quality inventory or the d028 fixture, regenerate them: `node infra/scripts/quality-inventory.mjs` and `UPDATE_D028=1` on the d028 test.

## 5. Staging

- App: https://naelao-dashboard-staging.pages.dev (also `naelao-shell-staging.pages.dev`). API router: https://naelao-router-staging.crzzphillip.workers.dev.
- Deploy: push to `Mcbt5s-Backup-2`. `deploy.yml` applies the ordered D1 migrations, checks the required schema, then deploys the workers. Watch it in GitHub Actions; both `deploy` and `ci` must be green.
- Test accounts: create throwaway ones with `node scripts/qa/browser/signup.mjs --suite <name> --count 1` (writes credentials only to the gitignored `.env.qa-accounts`). Use made-up data only.
- Secrets (Cloudflare token, OpenRouter key, Gmail test account) live in GitHub Actions secrets and the owner's accounts, not in this repo. If a check needs one you don't have, skip it and record `Blocked: <check> — needs <secret>`.

## 6. Is all the code on GitHub?

The threads' own cloud workspaces could not be read, so this table is built from what each thread reported and what GitHub holds. All 51 commit hashes the threads reported were found on GitHub.

| Thread | Code on GitHub? | What's missing |
|---|---|---|
| Design partner program for experts | **Partly lost** | Its last change (the send rule for code modules, workflows and connected-app drafts, section 8) was being tested and never committed. Redo it. |
| Cut bot token usage | **Recovered** | Its held patch lived only in the project Library. It is now in `thread-states/patches/unread-shell-unasked.patch` (applies cleanly on `b704fe65e`). Do not merge it until the search/fetch leak gap is closed. |
| Design budgeted deep problem-solving mode | On GitHub, with a small unknown | Code is on default. It was rerunning a test and starting to push `wip/deep-solve` when it stopped; any notes from that rerun are unknown. |
| Save everything for new project | Nothing to save | It stopped before writing anything. |
| The other 29 threads and the W6 session | **Fully on GitHub** | Every commit they reported is on the remote. |

## 7. Checklist, in order

Do these one at a time. Tick each in `docs/operations/implementation-queue.md` with the commit and result.

1. **Land the next staging push.**
   - Start from `claude/project-thread-vivk39` (tip `1e0e8ce3e`, same as `wip/bot-files`). It already contains: bot files (spec Part 35), approval emails (migration 0392), nightly learning `6eeab7e26` (0391), approval fixes `708748efb`, search fix `2afee62f`, knowledge publication ids (0394), schedule notes `6caa60328` (0395), cheap models, plan lookup, cloud desktop and course business. Its manifests require `0395_scheduled_job_notes`.
   - Merge the one missing commit: `git merge origin/claude/project-thread-vdtkz6` (commit `d24b23410`, adds the `preview` worker to `infra/release/deployment-manifest.json`; merges cleanly, checked).
   - Merge the latest `origin/Mcbt5s-Backup-2`, then run every command in section 4. Fix failures; regenerate the quality inventory.
   - Push: `git push origin HEAD:refs/heads/Mcbt5s-Backup-2`.
   - **Pass:** `deploy` and `ci` green in GitHub Actions; the staging database reports schema `0395_scheduled_job_notes`.
2. **Redo the lost partner-program change** (section 8) on a branch, test it, and land it as the next push after step 1.
3. **Run the live checks** in section 9, one thread at a time. Record each result in that thread's file and the ledger.
4. **Fix the staging password-reset link**: `workers/auth/wrangler.toml` line 46 sets `BUILDER_DASHBOARD_URL = https://staging-dash.naelao.com`, which has no DNS record. Point it at the real staging dashboard host. **Pass:** a reset email from a test account opens the reset page.
5. **Merge the docs-only branches** in one docs push (no deploy): `claude/project-thread-8nrs92` (wave 7 ledger and runner `93d4802`), `claude/project-thread-44bv8i` (wave 9 ledger), `claude/project-thread-qwazts` (spec Part 31 cost note). Check each with `git cherry origin/Mcbt5s-Backup-2 <branch>` first; some of their commits are already on default under other hashes.
6. **Continue the master spec.** Follow `docs/operations/implementation-queue.md` and `CLAUDE.md` ("Current task"). Open items that don't need the owner: SDK gaps from spec Part 36 (shared records and change events between extensions, approved outward actions and event triggers for workflows, payments and access for any extension, installing another customer's extension, reaching a business's own system); billing self-service (buy credits, change card, download invoices); Pins (P28.14), Project placement and the Space lead bot; the two open wave 8 items.
7. **Stop and ask the owner** for anything in section 10.

## 8. The lost partner-program change (redo it)

Thread: "Design partner program for experts". Its last pushed work is `708748efb` on `claude/project-thread-wswgu8` (already inside `vivk39`): approving a script covers only the sends written out in it; sending a saved email or text draft shows who it goes to and what it says; a read that runs by itself can't send or change anything, including through a web address or search (commits `e3929088`, `49667b7d`).

What it was doing when it stopped (04:49 to 04:52 UTC, never committed), as the coordinator asked:

1. **Code modules:** an approved code module may make only the sends its approval showed. Any send whose recipient or content is computed at run time asks the person at that moment.
2. **Workflows:** the same rule. Exception: a workflow the person has allowed to send by itself, within a set limit, keeps working exactly as today.
3. **Connected-app draft sends:** when a connected app (for example Gmail) is told to send a saved draft, look the draft up first, so the approval shows who it goes to and its text.

Where to look: the approval gate in `workers/agents/src/script-engine/loop.ts` (`hitlGate`, `approvalSubjectForAction`), the shell in `prebuilt/code-exec.ts`, workflow sends in `workers/workflows`, connected-app calls through `workers/mcp-hub`. Follow the pattern of `49667b7d`.

**Pass:** unit tests that show (a) a code module and a workflow with a computed recipient ask before sending, (b) a module or workflow sends exactly what its approval listed without asking again, (c) a limited self-sending workflow still sends without asking, (d) a draft send's approval text names the recipient and includes the body. Then, on staging, count approvals on the same research and send tasks as before and record before and after.

## 9. Live checks each thread still owes

Run these on staging after step 1. Use a new test account per check unless it says otherwise. Keep model spend under a few cents each.

| Thread | How to check | Pass |
|---|---|---|
| Build cloud desktop for bots | In a test account, ask the bot to open its cloud desktop, look at a page, then click a harmless link, then type into a field. Locally you can also run the browser check in `scripts/qa/desktop-inspect-check.mjs` (instructions at its top). | The look and the harmless click (including through the shell) don't ask; typing asks once; the local check ends with `wrong: 0`. |
| Find missing SDK pieces for templates | Install an extension, approve one outward send it makes, then remove the extension and reinstall it. | Only the approved send happens, exactly as shown; reinstall works with no leftover data or errors. |
| Build Naelao plans and credits | Three test accounts on Free, Growth and Business. For each, open the model list, cloud computer, storage and accounts-per-app limits. | Each shows its own plan's limits (Free 300, Growth 1,500, Business 6,000 credits; 1/3/10 accounts per app), never Free's for a paid plan. |
| Choose cheap models for each plan | On Free, try to save a model that isn't on Free's list; open the privacy page. | Saving is refused with a message naming the plan that has it; the privacy page loads and says some voice services store content. |
| Finish older master spec items | In the Terminal tab, have the bot type a command, approve it. Have a bot show a small app and open the preview link. Open the same link signed out and with one character changed. | The approved command runs and shows output; the preview opens for the owner; the signed-out and changed links are refused. |
| Let people edit bot files | Open a bot's instructions, a skill and a project note as `.md`, edit, export and import them; set guest instructions and message the bot as a guest. | Edits save and round-trip through export and import; a guest reply follows only the guest instructions. |
| Build course business with Naelao extensions | Create a product in the Store, a course, and a members chat; buy with the test checkout; open customer pages; probe Whop's sandbox. | The test checkout takes no money; the buyer sees the course and chat; Whop sandbox answers. |
| Build nightly bot learning | Switch it on for one test account, chat a little, trigger the nightly run, then undo a tip. | Cases and tips are saved (no insert errors), a tip is tested before use, undo removes it. Under 5 cents. |
| Design budgeted deep problem-solving mode | With Deep Solve switched on for a staging test account only, rerun the computer table task. | The task finishes; a delete, send or payment by a worker still asks; Deep Solve stays off for everyone else. |
| Fix scheduled workflow session error | Make a schedule that reports "unpaid orders you haven't told me about", run it three times with two or three note size limits. | All runs land in one chat; the second run doesn't repeat the first run's alert; record tokens and seconds per run against the baseline (21.4k tokens, about 8 s). |
| Run and improve agent benchmarks | Ask a bot to find something said in another of the owner's chats; repeat from a shared chat, a group and a schedule. | The owner's chat finds it by meaning; the shared chat, group and schedule search only their own chat. Record answers found, words only vs by meaning. |
| Design partner program for experts | After section 8 lands, rerun its approval counts. | Fewer approvals than before, and no send happens that the approval didn't show. |

## 10. Waiting on the owner (don't do these yourself)

- Approve the replacement picture model and the voice privacy wording when shown.
- Which countries for phone calls; a phone number for the two parked wave 6 items; the website chat retest only once they say their network is stable.
- Wave 7: keyboard and screen-reader check; GitHub reviewer on `sites-production`; contact form Turnstile and bot; test login.
- Wave 9 items that need them; close the staging test incident with Resolve if it still shows.
- GAIA benchmark terms; a full benchmark run on their key; adding key balance.
- A second Google account; web push keys as GitHub secrets; a native speaker's check of translations; the first service template.
- The two reminders in `CLAUDE.md` ("Remind the owner when the waves are done"): scoped Cloudflare tokens and a spare domain.
- Sending Whop a question (the owner does it).
- Anything in production.
