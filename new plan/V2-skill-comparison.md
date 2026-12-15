# V2 competitive-planning skill: single-planner vs skill comparison

Prototype skill: `new plan/skills/competitive-planning/SKILL.md`. Harness (scratch, not committed): `/tmp/claude-0/-home-user-Naelao-1/e3b8fe24-ba62-592c-bebe-40583f1babbf/scratchpad/cmp/{run.mjs,score.mjs,goals.json,out/,results.json}`.

## Method

- Three goals: G1 flag + D1 migration + route + test; G2 investigate and fix a flaky test; G3 research doc comparing three email providers. Each has 5 acceptance criteria (C1-C5) given identically to all planners.
- Planners were real tool-less model calls: `claude -p --tools "" --model <m> --output-format json`, one prompt, JSON-only output, no repair round, no critique round (the optional critique step was not exercised).
- Baseline: 1 haiku call, no perspective. Skill: 3 calls, haiku (minimal-cost), haiku (risk-first), sonnet (parallelism-first). Baseline plan is not part of the skill's candidate pool.
- Scoring: `score.mjs` implements V2-spec 8.4 gates (parse, <=12 tasks, unique ids, known deps, acyclic, required fields, forbidden fields, budget 400000) and the 8.5 formula without findings penalties. `risk` uses a `mitigationTaskIds` field I added to risks (the spec shape lacks it). Efficiency uses the sum of planner-reported `budget_tokens`. Selection: top score, ties within 0.02 broken by lower budget then slot; authors were anonymous to the scorer by construction (no judge used).

## Results

| Goal | Baseline (haiku) | minimal-cost (haiku) | risk-first (haiku) | parallel (sonnet) | Selected | Gain vs baseline |
|---|---|---|---|---|---|---|
| G1 | 0.893 (7 tasks, 215k) | **0.962** (4, 77k) | 0.878 (10, 245k) | 0.924 (10, 152k) | minimal-cost | +0.069 |
| G2 | 0.835 (10, 330k) | **0.913** (5, 175k) | gate fail: over_budget (415k) | 0.880 (11, 240k) | minimal-cost | +0.078 |
| G3 | 0.858 (10, 285k) | **0.948** (3, 105k) | 0.810 (11, 380k) | 0.919 (12, 162k) | minimal-cost | +0.090 |

- Validity failures: baseline 0 of 3; skill pool 1 of 9 (risk-first G2, over budget). Baseline would have been dropped 0 times; the pool never needed its fallback.
- Cost multiplier (tokens in+out, from CLI usage): 2.6x to 3.1x per goal, 2.85x overall (30.0k baseline vs 85.4k skill). Calls: 3x. Dollar cost by CLI-reported API price: about 18x overall ($0.0096 vs $0.175), because the single sonnet call dominated (about $0.045-0.06 each vs about $0.002-0.005 per haiku call). Latency: parallel, so roughly one slowest-planner call (sonnet) rather than 3x.

## What the score actually measured

Every valid plan from every planner scored 1.0 on coverage, structure, risk and verifiable. The only component that varied was efficiency, which is 1 - (sum of self-reported budget_tokens)/400000. So the "selected plan" is simply the plan with the smallest self-declared budget. The rubric did not discriminate on plan quality here; it discriminated on frugality, and the minimal-cost perspective was told to be frugal, so it won all three. The selection result is partly circular.

## Verdict

Inconclusive, leaning "not yet worth it as specified". The skill reliably picked a plan that scores 0.07-0.09 higher than baseline, but that gain is a cheaper token estimate, not evidence of a better plan; a 4-task plan for G1 may be under-scoped (it also may be fine). Cost is about 3x tokens and, with a sonnet planner, about 18x dollars. Useful signals: one real hard-gate catch (over_budget), and 1 of 3 haiku baselines using more than twice the budget of the minimal plan. Before relying on it: add rubric components that separate quality (criterion-to-task specificity, independent review of the winner, an LLM or human blind judge on a sample), and test with a cheaper third planner than sonnet.

## Caveats

- Tiny sample: 3 goals, one run each, no repeats; haiku/sonnet variance unmeasured.
- Measures plan quality by a structural rubric, not execution quality. Nothing was executed.
- No live engine: `engine.plan_and_delegate_goal`, `validateGoalDag` and real capability/authority gates were not used; the validator is a re-implementation of the spec table and may differ.
- Budget numbers are untrusted planner estimates (the spec says so); the 400000 budget is arbitrary and drove the one gate failure.
- The skill's perspectives were confounded with models (sonnet only ran "parallel"), and the baseline had no perspective prompt, so perspective and model effects cannot be separated.
- The critique round, repair round, and LLM tie-break were not run. Dollar figures come from the CLI's reported cost and include its fixed prompt overhead.
