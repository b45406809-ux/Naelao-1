# Planning benchmarks (master spec D07, NPB-1..3)

| Set | What it measures | Status |
|---|---|---|
| NPB-1 owner task suite (30 tasks, against CrewAI) | verified completion, tokens, time | not run: needs the comparison setup and a budget (spec cap $10) |
| NPB-2 graph fixtures (20 shapes) | correctness; parallelism against ideal | **run, 2026-12-27** |
| NPB-3 planner topology | semantic coverage, repeatability | not run: needs live model calls |

## NPB-2

`workers/agents/src/script-engine/goal-dag.bench.test.ts`, no model and no spend. Each shape runs through
`executeGoalDag` with four workers and equal-length tasks.

- Correct (every task run once, after everything it depends on, with a handoff from each): **20/20**. Target 100%.
- Parallelism against the ideal schedule: **1.00**. Target at least 0.90.

Limits: tasks of equal length, no failures, retries or resource waits; those are covered by `goal-dag.test.ts`.
