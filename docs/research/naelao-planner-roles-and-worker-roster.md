# Planner roles, worker roster and the just-bash shell (NPR plan)

Owner request (2026-11-30): planners should be able to look around cheaply, know exactly which workers
exist and what each can do, delegate to them (or build one on the fly), and search Naelao's tools and
skills. Space Assistant, Project Assistant and named project agents must stop behaving like the same
agent. Then deploy. Work is handed between Claude Code and Codex through this file and AGENTS.md:
update the checkpoint table after every pushed substep.

## Context (what exists)

- `workers/agents/src/script-engine/agent-topology.ts` — planner/worker boundary. Every non-leaf run
  is a planner (`NaelaoAgentDO.ts` ~8775: `plannerScope: projectId ? "project" : "space"`).
- `tool-surface.ts` `authorizeShell` (~1010) — planner shell allowlist; planner file reads were denied.
- `virtual-cli.ts` `plannerCoordinationCli` — `naelao ...` words map to operations.
- `prebuilt/goal-planner.ts` — `engine.plan_and_delegate_goal` (tasks carry `assigned_role`).
- `prebuilt/sub-agent.ts` — `agent.spawn` / `agent.send` / `agent.list_models`.
- just-bash shell: `just-bash-shell.ts`, `shell-extras/*` (yq, tar/zip, curl, python3/node router,
  sqlite3 on `ShellSqliteDO`). Flag `JUST_BASH_ENABLED`: staging true, production false.

## Tasks

| ID | Task | Status |
|---|---|---|
| NPR1 | Planner read-only shell: cat/ls/tree/grep/rg/head/tail/wc/jq/yq/find/diff/sort/uniq/cut + file READS allowed; no writes, no python/node/curl/sqlite3 | done (`PLANNER_SHELL_COMMANDS` in tool-surface.ts) |
| NPR2 | Worker roster (`worker-roster.ts`): predefined specialists (coder, researcher, data, browser, comms, writer) with summary, tools, skills, tier | done (`worker-roster.ts`) |
| NPR3 | `naelao workers list\|show <id>\|delegate --worker <id> --task <t>\|build --name --tools --skills --task`; `naelao skills list\|search\|read`; `naelao tools search <q>\|describe <op>` | done (ops `workers.*` in goal-planner.ts, CLI in virtual-cli.ts, test just-bash-surface.test.ts) |
| NPR4 | Enforce roster tools on delegated workers: map `assigned_role` (roster id or built worker) to the worker's allowed operations in the dispatch path (today "host selects a subset of the worker's configured tools") | done (pushed in 887e8186; staging deploy queued) |
| NPR5 | Split roles: Space Assistant = concierge/router (space tools, projects list, roster); Project Assistant = project lead (project files read-only, project agents, goal DAG); named project agents = leaf specialists with their own instructions/tools (no planner scope when chatted directly). Separate prompt sections in `tool-surface.ts` (~555) per scope | done (pushed in 2351376b) |
| NPR6 | Live proof on staging: a worker runs python3/node/sqlite3 through just-bash (one GLM 5.3 Flash run or owner in app), then flip `JUST_BASH_ENABLED` to "true" in `[env.production.vars]` of `workers/agents/wrangler.toml` | blocked (live call needs the NQA02 spend gate or owner-run app session) |
| NPR7 | Production deploy: dispatch `deploy.yml` with ref = tested session branch, `environment=production`, `confirm=deploy-production`, `frontends=true` | blocked on NPR6 live proof and production flag change; owner approved deploys 2026-11-30 |

## Checkpoints

| When | Commit | What passed | Next action |
|---|---|---|---|
| 2026-11-30 | 0787e7cf | just-bash extras + approval-resume payer fix + heredoc pre-check fix on staging; ~800 script-engine tests | NPR1–NPR3 |
| 2026-11-30 | d7d41714 (integrated at 1f9249eb) | NPR1–NPR3 implementation landed remotely. Lead independently ran 44 focused tests; added command-availability, planner write/direct-Read denial, forbidden runtimes/wrappers, and find execution/deletion-expression coverage. Read-only subagent reviews returned for NPR1 shell authorization, NPR2 catalog/roster, and NPR3 CLI adoption. | land this NPR1 hardening checkpoint; then review and integrate NPR4/NPR5 patches in serial, run their affected tests/typecheck, and continue NPR6 staging live proof before NPR7 production deploy |
| 2026-11-30 | 1f427e47 | NPR1–NPR3 hardening: 36/36 focused tests pass; Agents typecheck passes after building `@agentport/sdk`; `git diff --check` passes. A dynamic `find -exec "$CMD"` attempt is statically rejected and the virtual shell explicitly rejects find execution/deletion expressions. Outside changes `d7d41714` and merge `1f9249eb` are integrated. | review/integrate NPR5, then NPR4 |
| 2026-11-30 | 1f9249eb | NPR1–NPR3; agents suite green except 3 known pre-existing failures; staging deploy green | — |
| 2026-11-30 | 1f9249eb | Production run 46527338438: agents deployed; provisioner hit a Cloudflare queues API 500 (code 10500), failed job re-run | If the re-run failed, re-run failed jobs again (transient). Then NPR4, NPR5, NPR6 |
| 2026-11-30 | 36f0f109 | NPR5 role split is integrated locally: Space and Project Assistants have distinct guidance; a named Project agent is a leaf specialist only when the trusted roster confirms it is allowed and not the default lead; roster lookup failure preserves the Project lead boundary. Focused tests pass 38/38 across batch04/kernel and just-bash shell suites; Agents typecheck and `git diff --check` pass. `npr5_impl` returned its isolated four-file patch. | integrate and verify NPR4 |
| 2026-11-30 | 2235bbb3 | Outside checkpoint records production run `46527338438`; attempt 2 is in progress (production confirmation, Cloudflare auth and preflight passed; D1 migrations running; Workers, Pages and health pending). The production run targets `1f9249eb`; it does not contain NPR4–NPR6. | track current run; if failed, rerun failed jobs only; proceed with NPR4 then NPR6 staging proof |
| 2026-11-30 | 2351376b | NPR5 role split pushed; `npr5_impl` patch reviewed and integrated. Lead verification: 38/38 focused batch04/kernel and just-bash tests, Agents typecheck, `git diff --check`. Outside production checkpoint `2235bbb3` was merged and recorded. | NPR4 capability enforcement |
| 2026-11-30 | 887e8186 | NPR4 is pushed: roster profiles constrain fresh and resumed worker capability snapshots to configured prebuilt families and allowed skills; custom `workers.build` passes declared tool/skill limits through validation, dispatch and saved metadata; unknown custom roles without an allowlist fail closed. Focused worker-roster/goal-planner/batch04/delegation tests pass 30/30; Agents typecheck after local `@agentport/sdk` build and `git diff --check` pass. | staging deployment run `46529077147` |
| 2026-11-30 | 2594adfb | Production run `46527338438` attempt 2 succeeded (D1, Workers, Pages, health probe); the original Cloudflare queues API 500 did not recur. Health dependencies 11/11 and app 200. NPR5 staging run `46528822392` succeeded through health probe. NPR4 staging run `46529077147` is applying ordered D1 migrations; production run targeted `1f9249eb`, with `JUST_BASH_ENABLED` false. | finish NPR4 staging deployment; NPR6 live proof remains blocked until the NQA02 capped spend key or an owner-run staging app session is available |
| 2026-11-30 | a7523891 | Outside merge integrates NPR4/NPR5 and records the successful baseline production run. NPR4 (`887e8186`) and NPR5 (`2351376b`) are not yet on production. | staging-verify NPR4/NPR5, perform NPR6 live proof, then production flag flip and deploy the tested branch |
| 2026-11-30 | 0ea78e76 | NPR4 staging run `46529077147` succeeded through dependency install, package build, offline preflight, Cloudflare auth, D1, Workers, Pages and health probe. NPR5 staging run `46528822392` and baseline production run `46527338438` are also green. Production's `JUST_BASH_ENABLED` remains false; the NPR4/NPR5 code has only been verified in staging. | NPR6 live proof remains blocked until an owner-run staging app session or the NQA02 capped key is available |
| 2026-11-30 | current checkpoint | All deploys currently running are complete and successful. No owner app session is available in this workspace, and NQA02 still requires a separately capped OpenRouter key. Ruling: the baseline production run `46527338438` does not satisfy NPR7 for NPR4–NPR6 — the newest merge checkpoint confirms NPR4/NPR5 are not on production and requires the production deploy after NPR6's flag flip; cost if wrong: a second full-stack deploy is needed despite the baseline being healthy. | resume NPR6 once the owner runs the one staging-app proof or the NQA02 capped key is configured; keep the production just-bash flag off until proof, then deploy via NPR7 |
| 2026-11-30 | 8e990332 | Claude: NPR6 live attempt on staging (GLM 5.3 Flash) found a real bug: after approval, the resumed run waited for the model to re-issue the approved call, GLM returned no valid decision and gave up, so approved actions never ran. Fixed in loop.ts (approved resume runs the exact approved action first; gate + ledger still apply); test approved-resume.test.ts. Staging deploy running | rerun NPR6 proof (`naelao workers delegate --worker coder --task ...` with python3/node/sqlite3/yq), approve via inbox API; on success flip production `JUST_BASH_ENABLED` and deploy (NPR7) |
| 2026-12-01 | (dispatch fix) | Claude: NPR6 rerun showed approved resume now runs the action, but `naelao workers delegate` failed with goal_dispatch_cancelled_before_start: the outbox claim checked `rowsWritten !== 1`, and DO SQLite counts index writes (idx_goal_dispatch_outbox_run includes status). Fixed with RETURNING; shim supports write...RETURNING. agents do+script-engine 1134 pass; spaces 4 known failures only. **Follow-up for Codex:** audit the other `rowsWritten !== 1`/`=== 1` checks in NaelaoAgentDO.ts (lines ~4390, 5994, 6007, 6310, 6354, 7157, 7182, 7260, 10274, 12729, 13545) against tables whose indexes include the updated columns; convert to RETURNING | staging deploy, rerun NPR6 proof |
