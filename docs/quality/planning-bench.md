# Planning benchmarks (master spec D07, NPB-1..3)

| Set | What it measures | Status |
|---|---|---|
| NPB-1 owner task suite (30 tasks, against CrewAI) | verified completion, tokens, time | not run: needs the comparison setup and a budget (spec cap $10) |
| NPB-2 graph fixtures (20 shapes) | correctness; parallelism against ideal | **run, 2026-12-27** |
| NPB-3 planner topology | semantic coverage, repeatability | **run, 2026-12-27** |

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
