# Component Record: D06.8.13 tool-choice benchmark (D06-B1 TC)

```yaml
id: D06.8.13
catalog: []
owner-domain: D06 Agent loop
contract: [D06-B1 TC]
callers: [scripts/glm-tool-choice-bench.mjs]
stores: []
tests:
  - tests/unit/d06-tool-choice-bench.test.ts
  - workers/agents/src/script-engine/d06-tool-choice-fixture.test.ts
cost-classes: [live-model: GLM 5.3 Flash via OpenRouter, reserve before --live]
metrics: [first-tool-choice accuracy overall, per role and per tool; outcome counts correct / wrong_tool / bad_args / no_tool_call; reasoning-only count; finish_reason counts; usage tokens]
defects: []
rulings: [see Rulings]
competitors-read: []
claims: []
optimizations-tried: []
status: partial
```

## Contract and acceptance

- Spec D06-B1 TC (`docs/specs/naelao-master-spec.md`, D06.6, ~line 3212): 60 tiny tasks, production prompt and tools, single
  step, correct first tool (exact name AND required args valid); target >= 95% planner AND >= 95% worker; per-tool >= 90%;
  n=3 per task.
- Dataset labels (owner decision, 2026-12-21): `tc-001`..`tc-030` are `worker` (Bash, Read, Edit, Glob, Grep: file and shell
  work); `tc-031`..`tc-060` are `planner` (Delegate, AskUser, Naelao, Show, Discover: delegation, user questions, platform
  operations, display, discovery). Ids, inputs and expected tools are unchanged from the earlier dataset.
- Evidence level of this record: **mock/offline only**. No live run is recorded here. The live result of 42.8% in commit
  `01ec9e655` used the planner prompt on all 60 rows and scored Edit, Delegate and Show at 0 because the rows mix both
  roles. It is not comparable with a role-split run. The 2026-12-21 live run
  (`docs/quality/evidence/w1-tool-choice-bench-2026-12-21.json`, 25%) used the previous bench (one-line system prompt,
  max_tokens 64, pass/fail only) and is NOT a valid measure.

## What the bench now sends

Each call is the production first decision step for the row's role (`row.role` picks the fixture):

1. System message = `tests/eval-datasets/tool-choice-prompt-v1.json` `.planner.system` (12,502 chars) or `.worker.system`
   (12,501 chars). Both are built from source by
   `composeUniversalPrompt({ manifest: defaultManifest(<role>), protocol: composeSystemPrompt(undefined) })`
   (`workers/agents/src/script-engine/prompt-assembly.ts`, `reasoner.ts`), as `reasoner.ts` does when a manifest exists.
   The role changes only the `<agent_archetype>` layer (`Role: planner` / `Role: worker`). The kernel, space identity and
   founder layers are identical.
2. Tools = `decisionTools()` from `reasoner.ts` (10 tools: Bash, AskUser, Read, Edit, Glob, Grep, Delegate, Naelao, Show,
   Discover), in production order, as OpenAI-format function declarations with their full parameter schemas. The same
   10 tools are sent for both roles.
3. User message = the task text. `tool_choice: "auto"`, the provider routing body from CLAUDE.md, `max_tokens` 1024
   (`--max-tokens`, 1..8000).

Fixture shape: `{ planner: { role, source, system, tools }, worker: { role, source, system, tools } }`.

Drift guard: `workers/agents/src/script-engine/d06-tool-choice-fixture.test.ts` rebuilds BOTH role fixtures from source and
fails if either JSON differs. A second test checks that the planner and worker systems differ only in the `Role:` line.
Refresh with `UPDATE_TOOL_CHOICE_FIXTURE=1` after an intended source change.

## Scoring

A call is `correct` only when all three hold: the first tool call's name equals the expected tool, its `arguments` parse as
a JSON object, and the object contains every `required` parameter of that tool's schema (extra arguments are allowed).
Outcomes:

- `correct`: all three hold.
- `wrong_tool`: a tool call, but another tool name.
- `bad_args`: the expected tool name, but the arguments are not a JSON object or miss a required parameter.
- `no_tool_call`: no tool call at all.

`reasoningOnly` marks a reply with no call, no visible text and reasoning present (the signature of a cut-off reply).

## Aggregation

Per call: `outcome`, `chosen`, `finishReason`, `hadToolCall`, `reasoningOnly`, usage (prompt, completion, total, reasoning
tokens when reported). Aggregates: overall accuracy and outcome totals; accuracy per role (`planner`, `worker`) with its own
counts of each outcome; accuracy per expected tool with the same counts; finish-reason counts; reasoning-only count; usage
sums.

## Dry run (no network)

`node scripts/glm-tool-choice-bench.mjs --runs 3` prints:

- 60 tasks, 180 calls: 90 planner calls (30 tasks x 3), 90 worker calls (30 tasks x 3); 6 tasks per decision tool.
- Output cap: 184,320 tokens (180 x 1024).
- Input upper bound (2 chars per token): 1,456,779 tokens for 180 calls (about 485,600 per run).
- Input estimate (4 chars per token): 728,390 tokens.

The bound is conservative because each call counts its role's full system prompt and tool JSON. Use the 2-char figure for
the spend reservation. The lead runs the live pass; this record does not make it.

## Rulings

- Ruling: rows are labelled by role by id range (`tc-001`..`tc-030` worker, `tc-031`..`tc-060` planner), as the owner
  decided on 2026-12-21 — Cost if wrong: a row scored against the wrong prompt; the labels follow the owner's mapping, not a
  check of each task's intent.
- Ruling: the request is built from the production system prompt for the row's role, with the same 10 decision tools for
  both roles — the owner asked for the tools to stay the decision tools — Cost if wrong: a worker-only tool set would change
  the score for worker rows.
- Ruling: `bad_args` is its own outcome, not `correct` — the spec scores "exact name AND required args valid" — Cost if
  wrong: a call that names the right tool with a missing argument reads as a tool-choice success.
- Ruling: only required parameters are checked; extra arguments and argument values are not — the spec says "required args
  valid" and value checks need a per-tool schema validator — Cost if wrong: a call with a wrong value but all required keys
  is counted correct.
- Ruling: the user message is the raw task text, not production's JSON payload — payload fields (session, space, history)
  are not in the dataset and would dominate the input without changing the tool choice — Cost if wrong: the score may
  differ from production on payload-dependent rows.
- Ruling: no `reasoning` field is sent — production sends one only when `deps.reasoning` is set and that is not configured
  for these roles here — Cost if wrong: reasoning-token behavior may differ from production.
- Ruling: upper bound uses 2 characters per token — 4 is typical for English and JSON but undercounts non-Latin text; a bound
  must not undercount — Cost if wrong: the reservation is larger than needed (safe direction).
- Ruling: the drift guard lives in workers/agents (its vitest project owns `reasoner.ts` and its dependencies; the root test
  runner cannot load `reasoner.ts` without `shell-quote`) — Cost if wrong: none for correctness; the root test only reads
  the fixture.
- Ruling: the request is not sent with the free plan's default model or any model other than GLM 5.3 Flash — CLAUDE.md test
  model rule.
- Ruling: the pass bar is measured two ways, as the spec states it: >= 95% for each role (D06-B1 TC target) and >= 90% per
  expected tool (spec pass bar) — Cost if wrong: a run can pass one and fail the other; both are reported.

## Open items

- Live run not made. Needs a spend reservation (lead) and `--live --reservation-id <id> --out <file>`. The lead should use the
  2-char figure above for the reservation.
- Worker user message is not framed. Production wraps a worker's task in `framePlannerFirstGoal(goal, { worker: true })`
  (`workers/agents/src/script-engine/planner-first.ts`, `<worker_execution_contract>` and `<assigned_task>`). The bench sends
  the raw task text for both roles, so the worker score measures the worker system prompt, not the full worker framing.
- The planner and worker prompts both advertise all 10 decision tools. `PLANNER_TOOL_NAMES` in `planner-first.ts` lists 7
  planner tools (no Bash, Edit or Show). This record follows the owner's instruction (same 10 tools); whether the planner
  should see fewer tools is a production question, not a bench change.
- Pass bar (>= 95% per role, >= 90% per tool) is not yet measured with this bench.
