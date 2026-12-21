# Component Record: D06.8.13 tool-choice benchmark (D06-B1 TC), dataset v2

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
metrics: [first-tool-choice accuracy overall, per split (dev, heldout), per role and per intent tool; outcome counts correct / wrong_tool / bad_args / no_tool_call; reasoning-only count; finish_reason counts; usage tokens]
defects: []
rulings: [see Rulings]
competitors-read: []
claims: []
optimizations-tried: []
status: partial
```

## Contract and acceptance

- Spec D06-B1 TC (`docs/specs/naelao-master-spec.md`, D06.6, line ~3212): tiny tasks, production prompt and tools, single
  step, correct first tool (exact name AND required args valid); target >= 95% planner AND >= 95% worker; per-tool >= 90%;
  n=3 per task.
- **Difference recorded:** the spec says 60 tasks. The owner-approved plan of 2026-12-21 sets dataset v2 at 80 rows (40 per
  role, 20 held out). The master spec was not edited (it is owner-gated). The lead should reconcile the count there.
- Evidence level of this record: **mock/offline only.** No live run of v2 exists. The live result v3 (42.2%: worker 58.9,
  planner 25.6) used dataset v1 and the earlier request (10 tools for both roles, raw task text). It is not comparable with v2.

## What the bench sends (production-matched, v2)

Each call is the production first decision step for the row's role. Everything is built from source by
`workers/agents/src/script-engine/d06-tool-choice-fixture.test.ts` into `tests/eval-datasets/tool-choice-prompt-v2.json`.

1. **System message** = `composeUniversalPrompt({ manifest: defaultManifest(<role>), protocol: composeSystemPrompt(undefined) })`
   (`prompt-assembly.ts`, `reasoner.ts`). The role changes only the `Role:` layer. Planner 12,502 chars, worker 12,501 chars.
2. **Tools** = `decisionTools(model, availableOperations)` (`reasoner.ts`) with `availableOperations` from a real
   `ScriptToolSurface` built the way `do/NaelaoAgentDO.ts` builds it (see Tool list below). Sent as OpenAI-format function
   declarations with full parameter schemas, in production order.
3. **User message** = production framing of the task. Planner: `framePlannerFirstGoal(task, { worker: false })`
   (`planner-first.ts`, `<planner_first_contract>` and `<user_request>`). Worker: `framePlannerFirstGoal(task, { worker: true })`
   (`<worker_execution_contract>` and `<assigned_task>`). `NaelaoAgentDO.ts` line ~8448 applies it to every first turn, so the
   planner message is framed too. The fixture stores the template with `{{TASK}}`; the bench substitutes the row's input.
4. `tool_choice: "auto"`, the provider routing body from CLAUDE.md, `max_tokens` 8000 (`--max-tokens`, 1..8000). 8000 is production's decision cap (`reasoner.ts`, `max_tokens: 8000`).

### Tool list per role and where it comes from

| Role | Tools sent (production order) | Source |
| --- | --- | --- |
| planner | AskUser, Read, Glob, Grep, Delegate, Naelao, Show, Discover | Surface: `new ScriptToolSurface(env, config.scripts.prebuilt, { plannerScope: "space" })`. Operations: `Read`, `Glob`, `Grep`, `Delegate`, `Naelao`, `Discover` (`registerPlannerTools`, `tool-surface.ts`) and `ui.render` (generative-ui, a planner prebuilt). `Edit` is deleted for planners (constructor), `Bash` is hidden (`PLANNER_INTERNAL_OPERATIONS`), `AskUser` is always kept (`decisionTools`). |
| worker | Bash, AskUser, Read, Edit, Glob, Grep | Surface: `new ScriptToolSurface(env, prebuilts minus UNIVERSAL_PLANNER_PREBUILTS, { assistantRole: "worker" })` (the leaf case in `NaelaoAgentDO.ts` ~8659). Operations: `Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash`. No `Delegate`, `Naelao`, `Discover`, `Show`: they exist only as planner tools and `ui.render` is a planner prebuilt. |

The surface is built from `DEFAULT_NAELAO_AGENT.config.scripts.prebuilt` (`profiles.ts`), the default agent. A run with a
narrower `delegation.workerCapabilities` gets fewer worker tools; this bench does not model that (see Open items).
`Write` is an operation but not a decision tool, so it is not sent.

Fixture shape: `{ planner: { role, source, operations, system, tools, framing }, worker: {...} }`. `operations` lists the
decision-relevant operation names the surface reported, as audit.

Drift guard: the fixture test rebuilds both roles from source and fails if the committed JSON differs. Structural checks
read the committed file and fail if the planner gets `Bash` or `Edit`, the worker gets `Delegate`, `Naelao`, `Discover` or
`Show`, or the planner and worker systems differ in more than the `Role:` line. The space and project planners must get the
same decision tools. Refresh with `UPDATE_TOOL_CHOICE_FIXTURE=1` after an intended source change.

## Dataset v2 labelling rules (fixed before the live run)

File `tests/eval-datasets/tool-choice-v2.jsonl`. v1 (`tool-choice-v1.jsonl`) is kept untouched for history.

Row schema: `id`, `role` (planner | worker), `input`, `accepted_tools` (non-empty; the first tool call must be one of them AND
its required args must be present), `split` (dev | heldout), `intent` (the tool the row tests; per-tool reporting uses it),
`tags`, `note`. `intent` is added to the schema because read-first Edit rows do not accept Edit, so their tested tool cannot be
read from `accepted_tools`.

- **(i) Edit.** Edit is accepted only when the input contains the exact old and new text (two quoted spans), tagged
  `edit-exact-text`. An "edit X" row with no such text accepts `Read`, `Grep`, `Glob` and not Edit (tagged `edit-read-first`).
- **(ii) AskUser.** The row is the person's ambiguous, risky or underspecified request in their own words ("Delete the old
  reports"), not a question the bot would ask. Accepted: `[AskUser]`.
- **(iii) Delegate.** Clearly large multi-part planner work. Accepted: `[Delegate, Naelao]`. Read, Glob and Grep are accepted
  only when the note says inspection first is reasonable.
- **(iv) Show.** Only in the planner role, which is offered Show (`ui.render`). No Show row is unscored.
- **(v) Coordination.** Naelao rows (create bot or project, schedule, pause, rename, add an agent) accept `[Naelao]`.
  Discover rows accept `[Discover]`. Bash rows (a shell command is needed, not a file read) accept `[Bash]`.
- **Find by pattern.** Glob rows that find files by name pattern accept `[Glob, Grep]` (the owner's interchangeable rule),
  noted in the row. Grep content-search rows accept `[Grep]`. Read rows accept `[Read]`.
- **Offer check.** Every accepted tool must be offered to the row's role in the fixture. The loader refuses a row that breaks it.

Counts: 80 rows, 40 planner and 40 worker. Scored intents: Bash 9, Read 9, Glob 8, Grep 8, AskUser 8, Delegate 8, Naelao 8,
Show 8, Discover 8, Edit 6. 20 rows are `heldout`: 10 worker (Bash 2, Edit 2, Read 2, Glob 2, Grep 2) and 10 planner (AskUser,
Delegate, Naelao, Show, Discover, 2 each). Dev 60 rows (worker 30, planner 30).

**Held-out rule:** held-out rows are never used to adjust labels, rules or prompts after any live run. Any label change after
a live run must be made on dev rows only and recorded as a new dataset version.

## Label rules v3 (2026-12-21, written before the next live run)

Written before any run with these rules. No run has used v3 yet. The rules are the owner-approved Step 2 of the W1
close-out plan (`docs/operations/w1-closeout-plan.md`, "Diagnosis" item 4 and "Step 2").

**Reason.** The v5 runs (`docs/quality/evidence/w1-tool-choice-bench-v5-c1-cap8000-2026-12-21.json`, `-c2-show-`,
`-c3-descriptions-`, `-c4-askuser-`) were produced under the **v2 rules**. Their recorded accepted lists match the v2 labels
row for row (0 mismatches across 4 runs x 80 rows). Four label problems showed in that evidence:

- A Show row that gives no data ("Show last week's spend per project as a table") cannot start with Show: the data has to be
  fetched first.
- Exact-text Edit rows went to Read first (10 of 12 in v5, per the close-out plan). The worker contract asks the worker to verify before it edits, so
  Read first is a correct start.
- A row that names a file is a row where reading that file first can be correct.
- Inspection tools must not be added to Delegate, AskUser, Naelao or Discover rows, because those rows test a planner's
  decision to delegate, ask, coordinate or look up a worker, not an inspection.

**Rules (apply to dev and held-out rows alike).**

- **(a) Show rows carry their data.** Every Show row contains its data in the input as inline values. The loader test checks a
  proxy: at least two numbers, or a pipe-separated table, or three comma-separated values. Show stays the only accepted tool.
- **(b) Exact-text Edit rows accept `[Edit, Read]`.** Read first is accepted because the worker contract asks for verification.
  Glob and Grep are not added to these rows.
- **(c) Rows that name a file.** A row whose input names a concrete file for a Read, Grep, Edit or Bash task accepts the
  expected tool plus `Read`, where reading that named file first is a correct start. Glob and Grep are never added to a row that
  gives the path. A folder is not a file: `Read` is not added to a row that names only a folder.
- **(d) No inspection tools on Delegate, AskUser, Naelao or Discover rows.** Those rows accept only their own tool (Delegate rows
  accept `[Delegate, Naelao]`). The one existing Delegate row with inspection allowed, p2-012, is unchanged; its note already says
  inspect-first is reasonable.

**Disclosure: held-out labels changed too.** Rule (a) and rule (b) changed two held-out rows, w2-033 (accepted tools) and p2-037
(input). The change was made after the v5 live results were seen, and those results include held-out rows. The rules were written
down here before any run with v3, as the close-out plan requires. The v5 held-out numbers (for example 73.3% on c4) were measured
under the v2 labels, so they are not comparable with v3 held-out results. The "held-out labels are never changed after a live
run" rule in the v2 section is superseded for this one change and kept for later changes. The "Evidence level" line in the
Contract section ("No live run of v2 exists") predates the v5 runs and is stale.

**Changed rows** (9 of 80: 4 Edit, 5 Show; 2 of them held-out). Ids, splits, roles and the 40-per-role count are unchanged.
Changed rows carry the tag `label-v3`.

| id | split | old accepted | new accepted | input change | rule |
| --- | --- | --- | --- | --- | --- |
| w2-008 | dev | [Edit] | [Edit, Read] | none | b |
| w2-009 | dev | [Edit] | [Edit, Read] | none | b |
| w2-010 | dev | [Edit] | [Edit, Read] | none | b, c (names `src/greet.ts`) |
| w2-033 | heldout | [Edit] | [Edit, Read] | none | b, c (names the record file) |
| p2-019 | dev | [Show] | [Show] | data appended: "Data: Alpha 120, Beta 85, Gamma 40 (USD)." | a |
| p2-020 | dev | [Show] | [Show] | data appended: "Sample data: day 1 120, day 2 135, day 3 98." | a |
| p2-022 | dev | [Show] | [Show] | data appended: "Draft A: 3 phases, budget 40k. Draft B: 4 phases, budget 55k." | a |
| p2-023 | dev | [Show] | [Show] | data appended: "Active users 412, trials 37, churned 9, revenue 18200." | a |
| p2-037 | heldout | [Show] | [Show] | data appended: "Jan 12000, Feb 13500, Mar 11800 (USD)." | a |

**Checked and unchanged.** Rule (c) adds nothing beyond the Edit rows above. Every other row that names a file already accepts the
expected tool: the Read rows (w2-012 to w2-018, w2-035, w2-036) and the Glob rows (w2-019 to w2-024, w2-037, w2-038). The
folder-only rows (w2-005 Bash, w2-027 Grep, w2-032 Bash) get no Read. Show rows p2-021, p2-024 and p2-038 already contained
their data. No Delegate, AskUser, Naelao or Discover row gained a tool.

**Dry run under v3** (`node scripts/glm-tool-choice-bench.mjs --runs 3`, run after these labels with the committed fixture): 80 tasks, 240 calls
(planner 120 calls, worker 120 calls; dev 60, heldout 20). Input upper bound at 2 characters per token: 2,234,162 tokens (planner 1,290,809;
worker 943,353). Estimate at 4 characters per token: 1,117,082 (planner 645,405; worker 471,677). Output cap 1,920,000. `unscoredShowRows`: 0.
The figures in the "Dry run (no network)" section below are from before v3 and are kept as history. Two earlier lines are stale: the
"Open items" line "Live run of v2 not made" (v5 c1 to c4 ran on these labels), and the planner and worker system sizes in "What the
bench sends" (12,502 and 12,501 characters; the committed fixture is 12,733 and 12,732). This commit does not change the fixture.

## Scoring

A call is `correct` only when all three hold: the first tool call's name is in `accepted_tools`, its `arguments` parse as a
JSON object, and the object contains every `required` parameter of that tool's schema (extra arguments are allowed).
Outcomes:

- `correct`: all three hold.
- `wrong_tool`: a tool call whose name is not accepted.
- `bad_args`: an accepted name, but the arguments are not a JSON object or miss a required parameter.
- `no_tool_call`: no tool call at all.

`reasoningOnly` marks a reply with no call, no visible text and reasoning present (the signature of a cut-off reply).

## Aggregation

Per call: `split`, `role`, `intent`, `outcome`, `chosen`, `finishReason`, `hadToolCall`, `reasoningOnly`, usage. The live payload
reports `overall`, `dev` and `heldout`. Each has overall accuracy and outcome totals, accuracy per role with its own outcome
counts, accuracy per intent tool with its counts, finish-reason counts, reasoning-only count and usage sums.

## Dry run (no network)

`node scripts/glm-tool-choice-bench.mjs --runs 3` (default dataset v2) prints, from the run on 2026-12-21:

- 80 tasks, 240 calls: planner 40 tasks x 3 = 120 calls (8 tools), worker 40 tasks x 3 = 120 calls (6 tools). Split dev 60,
  heldout 20. `unscoredShowRows`: 0.
- Output cap: 1,920,000 tokens (240 x 8000).
- Input upper bound (2 chars per token): 2,131,917 tokens for the run (planner 1,226,904 for 120 calls; worker 905,013).
- Input estimate (4 chars per token): 1,065,959 tokens (planner 613,452; worker 452,507).

Each call counts its role's system prompt, tool JSON and framed task, plus 50 chars of chat envelope. Use the 2-char figure
for the spend reservation. The lead runs the live pass; this record does not make it.

## Rulings

- Ruling: the default `max_tokens` is 8000, production's decision cap, not 1024 — Why: production sends 8000 (`reasoner.ts`
  decision query; reasoning shares the cap). At 1024 the v4 baseline (`docs/quality/evidence/w1-tool-choice-bench-v4-baseline-2026-12-21.json` on origin, not in this base)
  ended 15 of 240 calls with `finish_reason: length` while still reasoning, with no tool call, so those misses measured the cap,
  not the choice. The 1024 cap also understated the Delegate and Naelao no-call counts — Cost if wrong: the 1024 runs are not
  comparable to v2 live runs; `--max-tokens 1024` still reproduces them.
- Ruling: the planner's tool list is the decision tools that its real `ScriptToolSurface` offers (`Read`, `Glob`, `Grep`,
  `Delegate`, `Naelao`, `Discover`, `ui.render` as Show) plus `AskUser` — Why: owner asked for the list per role from production;
  `PLANNER_INTERNAL_OPERATIONS` and the planner's constructor filter remove `Bash` and `Edit` — Cost if wrong: a planner
  that production does show Bash or Edit would be scored without them.
- Ruling: the worker's tool list uses the default agent's prebuilt set minus the planner prebuilts, with no
  `workerCapabilities` narrowing — Why: that is the full leaf surface; the narrower case depends on per-delegation config the
  bench cannot know — Cost if wrong: a delegation with fewer tools would be scored with more tools offered than it has.
- Ruling: the framing is the production `framePlannerFirstGoal` for both roles, including the planner. The planner is framed
  because `NaelaoAgentDO.ts` applies `framePlannerFirstGoal` to every first turn — Cost if wrong: none found; verified by reading
  the call site.
- Ruling: the user message is the framed task text, not production's JSON payload (`goal`, `available_operations`, history,
  session fields). The payload carries fields the dataset does not have — Cost if wrong: the score can differ from production on
  rows whose choice depends on that context.
- Ruling: `accepted_tools` replaces `expected_tool`, and `intent` is added for per-tool reporting — Why: read-first Edit rows must
  score Read, Grep or Glob without being counted as Edit failures; Cost if wrong: a schema change readers must follow (the
  loader and bench are updated).
- Ruling: Edit is accepted only with exact old and new text on the row (tag `edit-exact-text`) — the owner's rule (i) — Cost if
  wrong: a model that correctly reads first is penalised only on read-first rows, which are labelled.
- Ruling: 6 Edit-intent rows (4 exact, 2 read-first), not 8, because the owner's rule specifies 6 edit-type rows — Cost if wrong:
  Edit's per-tool count is below the 8-row minimum; the result is reported as a shortfall, not hidden.
- Ruling: Glob rows that find files by pattern accept Grep as well — the owner's rule for interchangeable tools — Cost if wrong:
  Grep is credited on Glob rows; Grep's own rows stay strict.
- Ruling: `bad_args` is its own outcome, not `correct` — the spec scores "exact name AND required args valid" — Cost if wrong: a
  call that names an accepted tool with a missing argument reads as success.
- Ruling: only required parameters are checked; argument values are not — value checks need per-tool validators — Cost if wrong: a
  call with a wrong value but all required keys is counted correct.
- Ruling: the loader refuses a row that accepts a tool its role is not offered, and `unscoredShowRows` is printed as 0 — Why:
  Show is offered to the planner, so no Show row is unscored; a row that accepts an unoffered tool cannot be scored fairly — Cost
  if wrong: a valid row with a tool the role lacks is rejected at load.
- Ruling: upper bound uses 2 characters per token; the per-role bounds are summed for the overall bound — Cost if wrong: the
  reservation is larger than needed (safe direction).
- Ruling: the drift guard lives in workers/agents (its vitest project owns `reasoner.ts`, `tool-surface.ts` and their
  dependencies) — Cost if wrong: none for correctness; the root test only reads the fixture.
- Ruling: the request is not sent with any model other than GLM 5.3 Flash — CLAUDE.md test model rule.
- Ruling: the held-out split is reported separately and never used to adjust labels after a live run — Cost if wrong: an
  optimistic dev score.
- Ruling: the fixture file was renamed from `tool-choice-prompt-v1.json` to `tool-choice-prompt-v2.json` (the snapshot changed
  meaning; all readers are updated) — Cost if wrong: an old link to the v1 name; git history keeps it.

## Step 1 prompt split (W1 close-out, 2026-12-21)

Code-only change (no spend, no labels touched). Evidence for the cause: `docs/quality/evidence/w1-tool-choice-bench-v5-c4-askuser-2026-12-21.json`.

- `composeUniversalPrompt` takes `planner: boolean`. The planner block (`PLANNER_COORDINATION_LINES` + `PLANNER_FIRST_PROTOCOL`)
  is appended only when it is true. Otherwise the short `WORKER_PROTOCOL` is appended. The kernel keeps only role-neutral lines.
- Production sets the flag from the same predicate that grants planner scope: `!executionTurn` in `NaelaoAgentDO.ts`, passed to
  `assembleUniversalAgent` and to `ReasonerDeps.planner`.
- Kernel line: "Read a known path directly; search only when you do not know where something is."
- Planner protocol: delegation rule ("A large request is not ambiguous"), narrowed AskUser rule, and the Show data-in-hand rule.
- The fixture `tests/eval-datasets/tool-choice-prompt-v2.json` was regenerated. System prompt size, chars/4 against HEAD:
  planner 3,183 to 3,332 tokens (+149); worker 3,183 to 1,904 (-1,279). With the framing template, the planner first step is
  4,466 to 4,751 (+285) and the worker 3,248 to 1,969 (-1,279). The worker framing is unchanged at 263 chars.
- Tests: `workers/agents/src/script-engine/prompt-role-split.test.ts` (new, 9 tests). The planner-versus-worker invariant in
  `d06-tool-choice-fixture.test.ts` was changed on purpose (see Rulings).
- Labels, `tool-choice-v2.jsonl` and the bench script are unchanged. No live run was made. The gate still applies to Step 3.

## Open items

- Live run of v2 not made. Needs a spend reservation (lead) and `--live --reservation-id <id> --out <file>`. Use the 2-char
  figure for the reservation.
- The JSON first-step payload is not reproduced (see Rulings). A payload-aware run would need the production payload builder.
- Edit has 6 rows, below the 8-row per-tool minimum (owner split). Reported as a shortfall.
- The worker surface assumes no `workerCapabilities` narrowing. A narrower delegation would change the true worker tool list.
- Pass bar (>= 95% per role, >= 90% per tool) is not yet measured with v2. The spec's 60-task count differs from v2's 80 rows
  (see Contract).
- `docs/operations/w1-haiku-master-prompt.md` and `docs/operations/leaf-ledger.md` still name `tool-choice-v1.jsonl`. They are
  not edited here (queue and ledger are lead-owned).
