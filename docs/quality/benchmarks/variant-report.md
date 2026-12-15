# Planner variant experiment — pre-registration

Date: 2026-12-02. **No variants were implemented or run.** Current source has no planner experiment selector. Live comparison is blocked by NQA02's missing capped OpenRouter key and staging budget configuration.

## Candidates

| Variant | Policy | Source seam / risk |
|---|---|---|
| A — Baseline | Current planner behavior | Control. Keep the current authorization/tool policy. |
| B — Plan then delegate | Answer simple questions directly; for multi-step/code/research goals create a compact DAG and delegate to role-matched workers | Prompt/tool descriptions and goal planner dispatch. Risk: over-planning trivial asks. |
| C — Single-worker first | Delegate one capable worker for execution or research; fan out only for independent subtasks | Worker roster/dispatch. Risk: slower independent work; lowers duplicated context/cost. |

Do not make planner Bash available: NPR8 prohibits it. Do not alter approvals or authorization between variants. Any selector must be server-side and staging-only, not user-request controlled.

## Experimental protocol

- Freeze suite, model `openrouter/z-ai/glm-5.3-flash`, cheapest-provider routing, account/plan, prompts, initial workspace, network settings and deployment SHA.
- Randomize paired task × variant order. Run at least five repetitions per task per variant only within the approved spend ceiling; predeclare a smaller subset if the full campaign exceeds it.
- Store every attempt, including failures and blocked calls. Score artifact/schema/code/source/trace criteria automatically where feasible.
- Report pass fraction with Wilson 95% intervals, paired wins, median and p95 duration, token totals and actual provider cost. Distinguish model mistakes, prompt/tool-description problems, platform defects and harness failures.
- Because no selector exists, first add a staging-only config seam with identical security behavior across variants, then validate the chosen task subset and budget before any live run.

**Decision:** none. There is no evidence to select a winner.
