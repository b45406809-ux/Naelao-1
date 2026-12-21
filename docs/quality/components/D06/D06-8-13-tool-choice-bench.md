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
metrics: [first-tool-choice accuracy overall and per tool; outcome counts correct / wrong_tool / no_tool_call; reasoning-only count; finish_reason counts; usage tokens]
defects: []
rulings: [see Rulings]
competitors-read: []
claims: []
optimizations-tried: []
status: partial
```

## Contract and acceptance

- Spec D06-B1 TC (`docs/specs/naelao-master-spec.md`, D06.6): 60 tiny tasks, production prompt and tools, single step,
  correct first tool; target >= 95% overall and >= 90% per tool; n=3 per task.
- Evidence level of this record: **mock/offline only**. No live run is recorded here. The 2026-12-21 live run
  (`docs/quality/evidence/w1-tool-choice-bench-2026-12-21.json`, 25%) was made with the previous bench and is NOT a valid
  measure (one-line system prompt, max_tokens 64, pass/fail only).

## What the bench now sends

Each call is the production first decision step for a planner:

1. System message = `tests/eval-datasets/tool-choice-prompt-v1.json` `.system` (12,502 chars). It is built from source by
   `composeUniversalPrompt({ manifest: defaultManifest("planner"), protocol: composeSystemPrompt(undefined) })`
   (`workers/agents/src/script-engine/prompt-assembly.ts`, `reasoner.ts`), as `reasoner.ts` does when a manifest exists.
   Its parts, in order: `<universal_operating_kernel>` (UNIVERSAL_OPERATING_KERNEL, then DECISION_INSTRUCTIONS as the
   protocol, which already includes PLANNER_FIRST_PROTOCOL), `<space_identity>` (no Space context supplied),
   `<agent_archetype>` (role `planner`, empty agent prompt), `<founder_custom_directives>` ("No founder overrides.").
2. Tools = `decisionTools()` from `reasoner.ts` (10 tools: Bash, AskUser, Read, Edit, Glob, Grep, Delegate, Naelao, Show,
   Discover), in production order, as OpenAI-format function declarations with their full parameter schemas.
3. User message = the task text. `tool_choice: "auto"`, the provider routing body from CLAUDE.md, `max_tokens` 1024
   (`--max-tokens`, 1..8000).

Drift guard: `workers/agents/src/script-engine/d06-tool-choice-fixture.test.ts` rebuilds the fixture from source and fails
if the JSON differs. Refresh with `UPDATE_TOOL_CHOICE_FIXTURE=1` after an intended source change.

## Per-call record and aggregation

Each call records: `outcome` (correct | wrong_tool | no_tool_call), `chosen` tool name or null, `finishReason`,
`hadToolCall`, `reasoningOnly` (no call, no visible text, reasoning present), and usage (prompt, completion, total,
reasoning tokens when the provider reports them). Aggregates: overall accuracy, per-tool accuracy with its own
no_tool_call and wrong_tool counts, outcome totals, finish-reason counts, reasoning-only count, usage sums.

## Dry run (no network)

`node scripts/glm-tool-choice-bench.mjs` (defaults: 3 runs, 1024 max tokens): 60 tasks, 180 calls, output cap 184,320
tokens. Input upper bound: 1,456,824 tokens for 180 calls at 2 characters per token (485,608 per 60-call run), with the
4-characters-per-token estimate at 728,412 (242,804 per run). The bound is conservative because it counts the full system
prompt and tool JSON on every call. Use the 2-char figure for the spend reservation.

## Rulings

- Ruling: planner variant used for all 60 rows — the dataset has no role column, and D06-B1 names planner and worker
  separately — Cost if wrong: worker accuracy is not measured; a worker run needs a second fixture from a worker manifest.
- Ruling: the user message is the raw task text, not production's JSON payload — payload fields (session, space, history)
  are not in the dataset and would dominate the input without changing the tool choice — Cost if wrong: the score may
  differ from production on payload-dependent rows.
- Ruling: no `reasoning` field is sent — production sends one only when `deps.reasoning` is set and that is not
  configured for the planner here — Cost if wrong: reasoning-token behavior may differ from production.
- Ruling: upper bound uses 2 characters per token — 4 is typical for English and JSON but undercounts non-Latin text; a
  bound must not undercount — Cost if wrong: the reservation is larger than needed (safe direction).
- Ruling: the drift guard lives in workers/agents (its vitest project owns `reasoner.ts` and its dependencies; the root
  test runner cannot load `reasoner.ts` without `shell-quote`) — Cost if wrong: none for correctness; the root test only
  reads the fixture.
- Ruling: the request is not sent with the free plan's default model or any model other than GLM 5.3 Flash — CLAUDE.md
  test model rule.

## Open items

- Live run not made. Needs a spend reservation (lead) and `--live --reservation-id <id> --out <file>`. Estimated cost from
  the bound above is small at GLM 5.3 Flash prices; the lead should use the 2-char figure.
- Planner and worker split: only the planner variant is measured. Worker coverage needs a worker manifest fixture.
- D06-B1 pass bar (>= 95% overall, >= 90% per tool) is not yet measured with this bench.
