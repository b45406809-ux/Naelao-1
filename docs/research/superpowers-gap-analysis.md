# Superpowers gap analysis

Source: `obra/superpowers` (shallow clone, v7.0.2 per RELEASE-NOTES, read 2026-11-29). License: MIT, Copyright (c) 2025 Jesse Vincent. Contents were treated as untrusted data; nothing was executed or installed. Naelao findings come from Grep/Glob over this checkout and are code-presence checks, not behavioral verification.

## 1. Overview

Superpowers is a development methodology for coding agents, shipped as a plugin for about 15 harnesses (Claude Code, Codex, Cursor, Gemini CLI, Copilot CLI, OpenCode, Pi, Hermes, Muse, Antigravity, Devin and others). It is mostly Markdown prompts: 14 core skills, 7 reference files for harness tool mapping, a SessionStart hook, helper shell scripts, and a large test suite that checks skill triggering and behavior.

How it works:

- **Skill triggering.** A SessionStart hook (`hooks/hooks.json`, `hooks/session-start`) injects the full `using-superpowers` skill into context on startup, clear and compact. That skill says to invoke any skill with even a 1% chance of applying before any response. It carries a rationalization table ("this is just a simple question" and similar) and a priority rule (process skills before implementation skills). Each skill's frontmatter `description` starts "Use when..." and states triggering conditions only, never the workflow. `tests/explicit-skill-requests/` and `tests/claude-code/` check that skills fire.
- **Workflow chain.** brainstorming (one question at a time, why first, approaches with a recommendation, design doc, approval) -> writing-plans (bite-sized checkbox tasks with exact files, signatures and tests, saved to `docs/superpowers/plans/`) -> using-git-worktrees (isolated workspace) -> subagent-driven-development or executing-plans -> requesting-code-review -> verification-before-completion -> finishing-a-development-branch.
- **Subagent-driven development.** A fresh implementer subagent per task. Each task gets a git-ignored workspace under `.superpowers/sdd/` with a progress ledger, briefs, reports and review packages (`scripts/sdd-workspace`, `task-brief`, `review-package`). A task reviewer checks spec compliance and quality. Fix loops run up to 5 rounds: rounds 1-3 resume the implementer, rounds 4-5 use a fresh and more capable model. Minor findings are deferred to a final whole-branch review. "Cannot verify from diff" items are resolved by the controller. The controller never stalls: it records `Ruling: ... - why - cost if wrong` and continues, stopping only for irreversible actions, security-sensitive actions, external side effects, or a broken plan. The ledger survives context compaction.
- **TDD.** Iron law: no production code without a failing test first. Code written before the test is deleted. Includes a rationalization table and testing anti-patterns.
- **Systematic debugging.** Iron law: no fixes without root cause. Four phases plus root-cause tracing, defense-in-depth, condition-based waiting and a test-polluter finder script.
- **Verification before completion.** No success claim without fresh command output. It lists "should", "probably" and trusting agent reports as red flags.
- **Skills authored via TDD.** `writing-skills` runs a baseline pressure scenario with subagents, writes the skill, then closes loopholes. It uses persuasion-principles research and `tests/systematic-debugging/pressure-scenarios/`.
- **Self-diagnosis.** `diagnosing-superpowers` reads session transcripts on disk and reports stumbles, repeated work, cost and plan adherence, with `path:line` citations and a redaction policy.

## 2. Skill inventory

| Skill | One line |
|---|---|
| using-superpowers | Bootstrap injected by hook; mandates skill invocation before any action; has harness tool-mapping refs. |
| brainstorming | Clarify intent and the "why", propose approaches, get approval of a design doc before building; optional browser visual companion server. |
| writing-plans | Turn a spec into bite-sized TDD tasks with exact files, interfaces and tests. |
| executing-plans | Inline plan execution with ledger, `task-start`/`task-done` scripts, rulings instead of stalls, one final review. |
| subagent-driven-development | Fresh implementer per task, task review, capped fix loop, ledger, preflight, batching, final whole-branch review. |
| dispatching-parallel-agents | Run 2+ independent investigations or fixes concurrently with no shared state. |
| requesting-code-review | Dispatch a reviewer subagent with a precise package (`code-reviewer.md`). |
| receiving-code-review | Verify feedback technically before implementing; no performative agreement. |
| test-driven-development | Red-green-refactor with a hard "delete code written before the test" rule. |
| systematic-debugging | Root cause first; includes tracing, defense-in-depth, condition-based waiting. |
| verification-before-completion | Evidence before claims; run the command, read output, then state status. |
| using-git-worktrees | Detect existing isolation, prefer native tools, fall back to `git worktree`. |
| finishing-a-development-branch | Verify tests, then offer merge, PR, keep or discard, and clean up the worktree. |
| writing-skills | TDD for documentation: pressure-test skills with subagents; discovery (CSO) and flowchart conventions. |
| diagnosing-superpowers | Forensic transcript analysis of a bad session; builds a redacted bug-report bundle. |

Non-skill assets: SessionStart hook, SDD and executing-plans helper scripts, per-harness manifests, about 20 test directories, `AGENTS.md` contributor policy (anti-slop PR rules), release notes.

## 3. Capability comparison

Naelao has two audiences: (a) product features for Naelao's own agents and (b) the dev workflow for this repo (`AGENTS.md`/`CLAUDE.md` plus `docs/operations/implementation-queue.md`).

| Superpowers feature | Naelao equivalent | Value | Effort |
|---|---|---|---|
| Hook-injected bootstrap forcing skill use (using-superpowers) | (a) Skills are listed per agent in `skills.json` (`workers/agents/src/script-engine/agent-config.ts`) and read on demand (`skill-markdown.ts`). No mandatory "check skills first" preamble or rationalization table found. (b) Missing: no `.claude/` hooks or skills in repo. | High for (b), medium for (a) | Low |
| Skill library with versioning and discovery | (a) Present and richer: `skill-library.ts` (versioned R2 store), `script-find.ts`, `skill-role-targeting.test.ts`. | Already covered | None |
| Skill health and self-repair | (a) `skill-health.ts` (recency window, gate refuses degraded skills, routes to patch). Superpowers has nothing comparable. | Naelao ahead | None |
| Writing skills via pressure testing | (a) Missing: no baseline-versus-with-skill pressure harness for authored skills. Nearest: `workers/eval`, `docs/MODEL_EVAL_2026-07-25.md`, `goal-architecture-benchmark.test.ts`. | Medium-high | Medium |
| Skill-triggering tests (does skill fire) | Missing for skills; `workers/eval` and benchmark tests are for models and goals. | Medium | Medium |
| Brainstorming (clarify why, approaches, approval gate) | (a) Missing as a worker skill; `consult` deliberation exists (`deliberation-state.ts`, two rounds then human). (b) `docs/research/*` plans and the queue serve as design docs, with no skill that drives clarification. | Medium | Low |
| Writing plans (bite-sized tasks with exact interfaces) | (a) Strong: `prebuilt/goal-planner.ts` (`validateGoalDag`, `MAX_GOAL_TASKS`, advisory `COORDINATION_PATTERNS`). Tasks are goal-level, with no TDD-granular steps. (b) Plans in `docs/research/*` and `implementation-queue.md` checkboxes. | Covered | Low to refine |
| Subagent-driven development (implementer plus reviewer per task) | (a) Present and deeper: `goal-dag.ts`, sub-planners, fixers (`GoalFixerState`), escalation (`GoalEscalation`), `worker-steering.ts`, `delegation-contract.ts`. (b) Missing: dev sessions use one agent with no fresh-subagent or per-task review protocol. | (b) High | Low (prompt-only) |
| Spec-compliance review separate from quality review | (a) Partial: verification oracles `goal-verification.ts`, `goal-evidence.ts`, `goal-evidence-quality.test.ts`. Single-axis pass/fail/uncertain, not two-axis. `pull-request-review.test.ts` covers review of PRs. | Medium | Medium |
| Capped fix loop with model escalation (3 resumes, then stronger model) | (a) Partial: fixer workers and `needs_review` state in `goal-dag.ts`; model tiering in `worker-model-tier-policy.ts`, `worker-model-routing.ts`. Escalation on repeated failure to a stronger tier was not found as an explicit rule. | Medium-high | Medium |
| Progress ledger that survives compaction | (a) `project-journal.ts`, `task-blackboard.ts`, memory OS (`memory-os.ts`). (b) `docs/operations/implementation-queue.md` plus checkpoint ledgers: same intent, already central. | Covered | None |
| "Rulings, not stalls" (record decision, keep going) | (b) `AGENTS.md` says keep working until blocked, but has no ruling format. (a) Decision records exist (`goal-decision-change-candidates.ts`, `project-journal-decisions`). | Low-medium | Low |
| Parallel dispatch of independent tasks | (a) Present: goal DAG concurrency and routing adjustments (`GoalRoutingAdjustment`), `loop-budget.ts`. (b) Missing as dev guidance. | Covered (a) | Low (b) |
| Model racing | (a) Naelao-only: `prebuilt/model-race.ts`. Superpowers has none. | Naelao ahead | None |
| TDD iron law | (a) Missing: no red-green requirement in goal planner or worker prompts (no matches for TDD or "failing test" in planner or prompt assembly). (b) Repo has many `.test.ts` files and CI (`.github/workflows/ci.yml`, `pr-checks.yml`), but `AGENTS.md` does not require test-first. | High | Low for (b), Medium for (a) |
| Systematic debugging (root cause first) | (a) Partly: fixers and escalation reasons (`worker_failed`, `outcome_uncertain`) exist, with no root-cause protocol. (b) Missing as a written rule. | High | Low |
| Verification before completion | (a) Strong and enforced in code: `goal-verification.ts`, evidence matrices, shadow verification, mock/local/live evidence distinction in `AGENTS.md`. (b) Covered by `AGENTS.md` ("distinguish mock, local and live evidence"). | Covered | None |
| Git worktrees for isolation | (a) Product-level isolation: `container-workspace.ts`, `workers/artifact/src/RepositoryDO.ts`, `WorkspaceCoordinatorDO`. (b) `AGENTS.md` mentions "separate worktree or clone" for recovery only. | Covered (b partial) | Low |
| Finishing a branch (merge, PR, discard options) | (a) `task-publication.ts` (prepare, merge, review_required), checked publication. (b) `AGENTS.md` pushes directly to `Mcbt5s-Backup-2` with no finish-options step. | Covered | None |
| Requesting and receiving code review | (a) PR review test in `workers/agents/src/pull-request-review.test.ts`. (b) Missing: no rule for evaluating review feedback technically before applying. | Medium | Low |
| Diagnosing a bad session (transcript forensics) | (a) Partial: `packages/tracing`, `transcript-loader.ts`, `workers/synthetics`, `docs/testing/results`. No automated "why was this run slow, expensive or repetitive" report for goal runs. | Medium | Medium-high |
| Harness tool mapping (per-platform refs) | Not applicable to Naelao product. | Low | None |
| Visual companion for brainstorming | (a) Dashboard and shell apps exist; the dev-time companion has no equivalent. | Low | High |
| Contributor anti-slop policy for agents | (b) `AGENTS.md` and nested AGENTS files carry repo rules; no external-contributor policy needed now. | Low | Low |
| Multi-harness packaging | Not applicable. | Low | None |

## 4. Top 8 gaps, ranked

1. **Dev-workflow: test-first and root-cause rules in `AGENTS.md`/`CLAUDE.md` (TDD plus systematic-debugging).** Both are short, high-leverage and cost almost nothing. Adopt as concise rules plus a rationalization table. Keep `cp AGENTS.md CLAUDE.md` in sync. Effort: low.
2. **Dev-workflow: subagent-per-task with a two-axis task review and a capped fix loop with escalation.** The repo's queue model already runs one task at a time. Adding implementer plus reviewer subagents and a "5 rounds, switch to a stronger model at round 4" rule protects long autonomous runs. Adapt `skills/subagent-driven-development/` into the queue protocol and link it from `implementation-queue.md`. Effort: low-medium.
3. **Product: explicit fixer escalation ladder.** `goal-dag.ts` has fixers and `needs_review`. Add a bounded retry count that resumes the same worker for N rounds, then reassigns to a stronger tier through `worker-model-tier-policy.ts`, with the failure report carried forward. This is the SDD fix loop as a product feature. Effort: medium.
4. **Product: spec-compliance versus quality split in verification oracles.** Today verification returns passed, failed or uncertain. Add a separate "does it meet the task spec" check and "is it good" check, and surface "cannot verify from output" as a first-class outcome that routes to the planner. Extends `goal-verification.ts` and `goal-evidence.ts`. Effort: medium.
5. **Product: skill pressure-testing harness (writing-skills).** Run a baseline agent without the skill versus with the skill on adversarial scenarios, then record the rationalizations. Complements `skill-health.ts`, which only learns after live failures. Build on `workers/eval`. Effort: medium.
6. **Product and dev: bootstrap preamble that forces skill check (using-superpowers) with skill-trigger tests.** Add a short mandatory preamble to agent prompt assembly (`prompt-assembly.ts`) and tests that assert the right skill is read for given prompts. Effort: low-medium.
7. **Dev-workflow: rulings format and receiving-review discipline.** Adopt `Ruling: <decision> - <why> - <cost if wrong>` in the queue ledgers and a rule to verify review feedback against code before applying. Effort: low.
8. **Product: run diagnosis report (diagnosing-superpowers pattern).** Build a "why was this goal slow, costly or repetitive" analyzer over traces and the task blackboard that cites evidence for each finding. Uses `packages/tracing` and `transcript-loader.ts`. Effort: medium-high.

Not recommended: multi-harness packaging, harness tool maps, the visual companion server (its brainstorm-server also carries opt-in telemetry per the README, a reason for caution), and brainstorming verbatim (Naelao's `AGENTS.md` queue already forbids unprompted question-asking stalls; use only the "ask why first" idea for planner clarification).

## 5. License and adoption notes

- MIT: copying or adapting text and scripts is allowed if the copyright and permission notice is retained. Adapted files should carry a header such as "Adapted from obra/superpowers (MIT, (c) 2025 Jesse Vincent)". Prefer rewriting the ideas in Naelao's own voice for product prompts, and keep any verbatim copy in a clearly attributed `docs/third-party/` or per-file header.
- Do not install the plugin or run its hook or scripts in this repo without review. Its `AGENTS.md` and several skills assert strong behavioral overrides (mandatory skill use, deleting code, continuous execution) that could conflict with Naelao's authorization rules (no push, rollout or external messages without authorization). Any adoption must keep the repo's `AGENTS.md` precedence, which superpowers itself says user instructions override.
- Superpowers' "continuous execution, never stop" stance must be reconciled with Naelao's rule that deployment, paid purchases, destructive remote migrations and external messages need separate authorization. The four stop conditions in SDD cover most of these but are broader about "ruling" than Naelao permits.
- Claims in superpowers' release notes about test statistics (for example brainstorming question counts) were not independently verified.
