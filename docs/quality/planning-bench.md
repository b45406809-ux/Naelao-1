# Planning benchmarks (master spec D07, NPB-1..3)

| Set | What it measures | Status |
|---|---|---|
| NPB-1 owner task suite (30 tasks, against CrewAI) | verified completion, tokens, time | **run, 2026-12-27**: 29/30, level with CrewAI; 3.7 times the tokens |
| NPB-2 graph fixtures (20 shapes) | correctness; parallelism against ideal | **run, 2026-12-27** |
| NPB-3 planner topology | semantic coverage, repeatability | **run, 2026-12-27** |

## NPB-1, staging, 2026-12-27

Thirty owner-style tasks (`infra/scripts/planning-npb1.py`): ten kinds (takings, invoices, stock, pay, quote,
bookings, margins, reviews, budget, job order), three sets of figures each. A reply passes when every asked-for line
is right. Both sides use GLM 5.3 Flash with the same provider routing. Naelao: a new chat on staging per task.
CrewAI 1.15.55: a hierarchical crew with a manager and two workers (`planning-npb1-crewai.py`), run locally.

| Measure | Naelao | CrewAI hierarchical |
|---|---:|---:|
| Tasks passed | 29/30 | 29/30 |
| Tokens, total | 526,283 | 142,498 |
| Tokens per task, middle | 12,419 | 4,566 |
| Seconds per task, middle / 95th percentile | 22 / 32 | 12 / 20 |

- The target (completion at least CrewAI's) is met. **Naelao costs more and is slower**: its assistant carries its
  full instructions and tools into every chat, and the times include a 5 s polling step.
- Both failed the same task: asked for the profit on 20 of each item, neither gave the total on the asked-for line.
- Naelao mostly answered in one model call, so these tasks measure owner-style work, not the planner. NPB-2 and
  NPB-3 cover planning.
- Limits: ten task shapes, one run each, answers checked in the reply (no files produced). Cost for both sides and a
  10-task pilot: $0.076. The pilot failed 7 of 10, mostly because the checker refused right answers written on one
  line; the checker and wording were fixed before this run. One overtime answer was then rescored after a rounding
  error in the checker.

## NPB-2

`workers/agents/src/script-engine/goal-dag.bench.test.ts`, no model and no spend. Each shape runs through
`executeGoalDag` with four workers and equal-length tasks.

- Correct (every task run once, after everything it depends on, with a handoff from each): **20/20**. Target 100%.
- Parallelism against the ideal schedule: **1.00**. Target at least 0.90.

Limits: tasks of equal length, no failures, retries or resource waits; those are covered by `goal-dag.test.ts`.

## NPB-3, 2026-12-27

`goal-architecture-benchmark.test.ts`, GLM 5.3 Flash, 12 planning objectives, three runs each (36 calls, under one cent).

| Measure | Result | Target |
|---|---|---|
| Required points covered by the plan | **66 of 66** | 0.90 |
| Valid plan JSON | 36 of 36 | - |
| Valid task graph | 33 of 36 | - |
| Same required points covered on every run (held-out objectives with 3 valid runs) | 7 of 7 | - |
| Same graph shape on every run | 4 of 7 | - |
| Same wording on every run | 0 of 7 | - |
| Planning time, middle / 95th percentile | 1.5 s / 3.1 s | - |

Coverage is a small word check written with the objectives, counted on valid graphs; workers were simulated. The
three invalid graphs were refused by the validator, not run.

## Wording after a late approval (D07.8.3), 2026-12-27

`scripts/approval-wording-bench.mjs`: ten made-up requests whose approved step finished (7) or failed (3) after the
planner's run had ended. GLM 5.3 Flash with the production planner prompt, tools, reply limit and continuation text,
called directly, not through a deployed bot. Cost $0.009 for two runs.

- **0 of 10 said the step was still waiting.** 9 of 10 passed the automatic check. The tenth explained that the
  channel did not exist and asked which one to use, which the check counts as a miss.
- The first run used a 3,000-token reply limit instead of production's 8,000 and stopped at the first tool call. It
  scored 7 of 10: one drew a chart first and two came back empty. None of those said "waiting" either. The limit was
  corrected and the run repeated.
- Some answers added small details the result did not state, such as "nothing was corrupted". Not scored here.
