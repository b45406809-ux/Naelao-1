# Naelao Context-Cost Routing: implementation spec

**Naelao decides what context is worth paying for; OpenRouter picks a model from the options Naelao allows.**

**Status:** Approved by the owner on 2026-12-11 (decisions in §12) and linked from the [master spec](naelao-master-spec.md) Part 0.1. Implementation spec for D06.M1 (model policy and routing), D06.M2 (request assembly), D06.M5 (spend control) and their D10.M3/M4 admission dependencies. Coding may start with WP0. Turning any flag on in any environment, production deploys and live spend outside §11 still need separate authorization. It does not change Wave 1 order.
**Scope in one line:** the **planner** uses the model the user selected (or the default); Standard through Ultra apply only to the planner. **Workers** inherit neither the planner's model nor its speed. They use independent price-first routing among eligible models in Naelao's existing Free plan catalog.
**Code baseline:** `b45406809-ux/Naelao-1` @ `b2d2657` (2026-12-11).
**Written for:** a smaller coding agent. Every work package is small, names the exact files, gives inputs and outputs, lists tests to write first, and says what it must not do.
**Source idea:** the owner's summary of an outside chat (2026-12-11). The owner's product decisions are recorded as decided (§12). The outside chat's specific prices and OpenRouter routing guarantees are still **not verified for Naelao**: every provider behaviour or price in this file is marked **Assumption (verify in WP0)** unless it cites repo code.

---

## 0. How to use this spec (read first)

1. Do the work packages in order (§9). Do not start a package until the one it depends on is merged. Each package lists **Read first** sections; read those and the package itself, nothing else is required.
2. In each package: write the listed tests first, run them and see them fail, then write the code, then run them again.
3. Touch **only** the files the package lists. If you think another file must change, stop that package and record `Blocked: <file> not in scope — needs lead review`.
4. Never call a paid model in WP0–WP8, WP10–WP12. Every test there is T0 (pure code) or T1 (recorded fixtures with a mocked `fetch`). Only WP9 Phase 2 makes paid calls, under the rules in that package.
5. Never add a model identifier to a commit message, PR text or code comment (master spec N9). Tests and data files may contain them.
6. Run, for every package that touches a worker or package:
   - `pnpm --filter @naelao/billing-core test` and `pnpm --filter @naelao/billing-core typecheck` (billing-core packages)
   - `pnpm --filter @naelao/agents-worker exec vitest run <the test files you touched>` and the Agents typecheck (agents worker)
   - `git diff --check`
   Check the package names in each `package.json` before running; use the names you find.
7. Label all evidence `mock`, `local`, `staging-live` or `production-live` (master spec N12).
8. Git and checkpoints follow the repo's `CLAUDE.md`: one substep = one commit = one push = one checkpoint line in `docs/operations/implementation-queue.md` under the "Context-cost routing" entry (task, substep, commit, what passed, what remains, exact next action). Every new flag is added as `"false"`, so flag-off code is safe on staging.
9. If a test you were told to write cannot pass without touching a file outside the package, do not widen scope: record `Blocked:` as in rule 3 and move to the next independent package.

---

## 1. Goals and non-goals

### Goals

- **G1 Worker routing with Naelao in charge.** For **worker** steps, Naelao builds the set of models the step may use (the *eligible set*) from the **free-plan catalog**, the tools and modalities the step needs, the payer, and the budget the worker inherited. OpenRouter may choose among that set only. Manual mode (one pinned worker model) stays available for predictable runs. Workers never inherit the planner's model. **Planner** steps are never routed: they use the model the user selected from any model their plan allows, or the default when none is selected.
- **G1b Planner speed follows the plan.** Free and growth planners use Standard; business and enterprise planners can pick any speed. Worker routing and billing are independent of that choice (§4.4).
- **G2 Long-context price cliff.** Before a request would cross into a pricier price tier, deterministic code compares three options: keep the context, compact it, or switch to an eligible model. If the run is nearly done, paying the premium can be the cheapest option, and the code must be able to choose it.
- **G3 Code decides; a cheap model may advise.** Code checks prices, cache effects and hard limits. Only when two options are genuinely close may a cheap decision model see a **small task summary** (never the conversation) and recommend one. Its answer can never override a budget or limit.
- **G4 Rules first.** Ship deterministic rules and trimming of redundant tool output first. Add the judge only if a benchmark shows it lowers **cost per successful run**.

### Non-goals (do not build these)

- No UI work. The manual/auto setting is an API/config field only; a user-visible option is out of scope for this spec.
- No change to the default model, the cheapest-provider routing object, or the test model rule.
- No change to how the planner model is chosen. The user keeps picking any model their plan allows (`evaluatePlanModelAccess`, `planModelCatalog`).
- No hand edits to the plan catalogs. `openrouter-plan-catalog.data.ts` is generated by `infra/scripts/build-openrouter-plan-catalog.mjs`.
- No wallet debits. Wallet stays in B7 shadow mode (D10.M6.3).
- No new LLM client. Use `workers/agents/src/shared/ai-client.ts` for inference and `packages/agent-sdk/src/fast-decision.ts` (System One) for the judge.
- No change to `MAX_REASONER_INPUT_TOKENS` (32,000) or the step compaction defaults. The owner accepted that the price-cliff logic has little effect until that ceiling is raised (§12, D3).
- No BYOK selection. A BYOK model never gets an eligible set larger than one model (`authorizedFailoversForModel` already returns `[]` for BYOK).
- No production deploy, no flag turned on in any environment, no secret added.

---

## 2. Words used in this spec

- **Eligible set**: the ordered list of models one request may run on, built by Naelao. Manual mode = a set of exactly one.
- **Selection mode**: `"manual"` (Naelao pins one model) or `"openrouter_select"` (Naelao sends the eligible set and OpenRouter picks).
- **Price schedule**: a model's prices as a list of tiers by input size. Most models have one tier. A *price cliff* is the input size where the next tier starts.
- **Inherited budget**: the most a planner or worker may still spend, in micro-USD, derived from its parent's remaining budget and its own cap.
- **Context action**: `keep`, `compact` or `switch`.
- **Clear / unclear**: a cliff decision is *clear* when the cheapest option beats the next one by more than the margin (default 15%) or the remaining-steps estimate is confident; otherwise *unclear*.
- **Judge**: the System One decision client used in advisory mode.
- **Planner**: the run's top-level reasoner (depth 0) that talks to the user and plans. Its model is the user's choice.
- **Worker**: a delegated child run (depth ≥ 1) that executes a planned task. Its model comes from the worker pool.
- **Worker pool**: the free-plan catalog (`PLAN_CATALOG_DATA.free`), filtered by live evidence and the checks in §4.1.
- **Planner speed policy**: the mapping from plan tier to whether the user may pick a planner speed and its OpenRouter `provider` routing object (§4.4).

---

## 3. What exists today (verified in code at `b2d2657`)

| Concern | Where | What it means for this spec |
|---|---|---|
| Allowed models and context windows | `packages/billing-core/src/models.ts` (`ALLOWED_MODELS`, `MODEL_CONTEXT_WINDOWS`, `contextWindowForModel`) | Windows are approximate platform defaults, not verified per provider. |
| Plan model access | `packages/billing-core/src/openrouter-plan-catalog.ts` (`planModelCatalog`, `evaluatePlanModelAccess`, `PLAN_EXTRA_MODEL_BLEND_CAP_USD_PER_1M`, `OPENROUTER_CHEAPEST_PROVIDER_ROUTING`) | Reuse `evaluatePlanModelAccess` as the plan filter. Unknown price already fails closed. |
| Free-plan catalog (worker pool source) | `packages/billing-core/src/openrouter-plan-catalog.data.ts` (`PLAN_CATALOG_DATA.free`, snapshot `2026-11-30`, generated by `infra/scripts/build-openrouter-plan-catalog.mjs`); read through `planModelCatalog("free")` / `isInPlanCatalog("free", model)` in `openrouter-plan-catalog.ts` | Ten models, default GLM 5.3 Flash. Its `floor*` prices are build-time snapshots, so the eligible set must still use fresh live evidence. |
| Speed tiers (provider routing) | `packages/billing-core/src/speed.ts` (`SPEED_LEVELS` standard/fast/very_fast/ultra, `openRouterRoutingForSpeed`, `priceForSpeed`); chosen per message in `workers/agents/src/index.ts` (~line 2719) and applied in `NaelaoAgentDO.ts` (~line 8756, 8915) | No plan gating was found: any plan can request any speed today. The provider policy (§4.4) builds on these tiers instead of adding new routing objects. |
| Catalog evidence | `workers/agents/src/shared/openrouter-model-catalog.ts` (`OpenRouterModelCandidate`, `isOpenRouterPlannerCandidate`, `isCheaperCompatiblePlannerFallback`) | Candidates carry one prompt price and one completion price. **No tier or cache-read price is parsed today.** |
| Request body | `workers/agents/src/shared/ai-client.ts` `buildUniversalBody` | Sends one `model`. `fallbacks` is accepted but deliberately **not encoded** ("no cross-provider failover"). Reads `cached_input_tokens` and `usage.cost`. |
| Per-call input ceiling | `workers/agents/src/script-engine/request-context-budget.ts` (`MAX_REASONER_INPUT_TOKENS = 32_000`, `boundReasonerRequestContext`) | The main reasoner never sends more than ~32k input tokens. The owner accepted this for now (§12, D3). |
| Step compaction | `workers/agents/src/script-engine/step-context.ts` (`compactSteps`, `DEFAULT_STEP_CONTEXT_LIMITS`, `STEP_COMPACTION_BLOCK_SIZE = 5`) | Folds older steps into a digest. Does not detect repeated identical outputs. |
| Tool output spill | `workers/agents/src/script-engine/tool-output.ts` (`TOOL_OUTPUT_TOKEN_LIMIT = 1_500`, `offloadToolOutput`) | Large outputs already spill to a file. Redundancy, not size, is the gap. |
| Loop budget | `workers/agents/src/script-engine/loop-budget.ts` (`assessBudget`, `DEFAULT_LOOP_BUDGET`) and `loop.ts` (calls `compactSteps` at ~line 1455, overflow retry at ~line 1518) | The hook point for the cliff check is just before `reasoner.decide` in `loop.ts`. |
| Reservations | `reasoner.ts` `reserveInferenceCost` (~lines 951, 1255) → billing reservations (D06.M5, D10.M3) | Reservation must use the **highest** price in the eligible set. |
| Goal ceiling | `workers/agents/src/goal-credit-ceiling.ts` (`admitGoalTaskDispatch`, `readGoalCreditState`) | Source of a worker's inherited budget for goal runs. |
| Worker model choice | `workers/agents/src/script-engine/worker-model-routing.ts` (`resolveWorkerModel`, `selectWorkerModel`, `isWorkerPriceAllowed`) | OpenRouter planners get the pinned economy worker. Owner pools with `selectionMode: "automatic"` already pick the cheapest configured model in Naelao. |
| Judge client | `packages/agent-sdk/src/fast-decision.ts` (`FastDecisionGateway.choice`, `deterministicChoice`) | Advisory only (master spec Part 16.1). Reuse it. |
| Audit spend gate (NQA02) | `packages/billing-core/src/audit-spend-gate.ts`, `workers/agents/src/shared/audit-gate.ts` | Applies to audit/test budgets only, not production user traffic. All live benchmark calls go through it. |
| Campaign ledger | `scripts/qa/spend-ledger.mjs` (`CAMPAIGN_CAP_USD = 2`, allocations `glm 0.85`, `decisions 0.10`, …) | Any live benchmark call is admitted against these allocations. |

---

## 4. Routing design (G1)

### 4.0 Scope: planner versus worker

| | Planner (depth 0) | Worker (depth ≥ 1) |
|---|---|---|
| Model | The model the user selected, from any model their plan allows (`evaluatePlanModelAccess`), or the default (`defaultModelForPlan`, GLM 5.3 Flash) when none is selected. Unchanged by this spec. | Never the planner's model by inheritance. OpenRouter picks from Naelao's cheap pool (`openrouter_select`); if that is unavailable, Naelao picks the cheapest eligible pool model (WP12). |
| Selection mode | Always `manual`. | `openrouter_select` when routing is enabled; `manual` (one pinned pool model) stays available for predictable runs. |
| Cliff options (§6) | `keep` or `compact`. Never `switch`. | `keep`, `compact`, or `switch` within the worker pool. |
| Speed / provider routing | The user's speed choice if their plan allows it, else Standard (§4.4). | Independent price-first routing for the worker's task and budget (§4.4); no planner speed or multiplier. |
| BYOK | Unchanged. | Unchanged: a BYOK worker keeps its authorized route (`resolveWorkerModel`). |

How to tell them apart in code: use the existing delegation depth (`modelForDelegationDepth` / `DEPTH_MODELS` in `reasoner.ts`, and the worker path through `selectWorkerModel` in `worker-model-routing.ts`). Do not add a new role field if depth already identifies the role; WP4 records which signal it used.

### 4.1 The eligible set (workers only)

`eligibleModels(input) → { models: EligibleModel[], excluded: Exclusion[] }` is a pure function. A model is eligible only if **all** of these hold, checked in this order (the first failure is the exclusion reason):

1. `payer_mismatch`: the candidate's payer equals the run's payer (`platform` or `byok`). BYOK runs: only the pinned model.
2. `not_in_worker_pool`: `isInPlanCatalog("free", model)` is true. (Every plan's own access check already admits lower-plan catalog models through `isInPlanOrLowerCatalog`, so a free-catalog model is allowed on every plan; check `evaluatePlanModelAccess(plan, model, price).allowed` as well, as defence in depth.)
3. `evidence_stale`: `isOpenRouterPlannerCandidate(candidate, now)` is true (fresh tool-capable card).
4. `missing_modality`: the candidate's `inputModalities` include every modality the step needs.
5. `missing_parameter`: the candidate's `supportedParameters` include every parameter the request will send (`tools`, `tool_choice`, `reasoning` when used, `response_format` when used).
6. `window_too_small`: `contextLength ≥ requiredContextTokens`.
7. `price_unknown`: the candidate has a complete price schedule (§5.1).
8. `over_inherited_budget`: the worst-case cost of the next request on this model (§5.2) ≤ the inherited budget's remaining micro-USD.
9. `over_price_ceiling`: blended price ≤ the run's price ceiling, if one is set (economy workers keep `isWorkerPriceAllowed`).

Sort the result by worst-case next-request cost, ascending, then by model id (stable). Cap the set at **5** models (assumption: smaller sets keep selection predictable; tune after WP9).

### 4.2 Selection modes

| Mode | Body sent | When |
|---|---|---|
| `manual` | One `model` plus provider routing for the current step's role. | Every planner step; a worker step when any condition in the next row fails or the run config asks for `manual`. |
| `openrouter_select` | The eligible set in the request shape verified by WP0, plus the worker's independent provider routing object. | Flag `OPENROUTER_MODEL_SELECTION_ENABLED === "true"` **and** run config `modelSelection` is not `"manual"` (default `"auto"`) **and** the step is a **worker** step **and** payer is `platform` **and** eligible set has ≥ 2 models. |

**Verified by WP0 (catalog evidence, [`docs/research/context-cost-routing-verification.md`](../research/context-cost-routing-verification.md), 2026-12-11):** use **Shape A**. Send `models: [<eligible ids>]` instead of `model`, and change only `provider.sort` from `"price"` to `{ "by": "price", "partition": "none" }`, so OpenRouter ranks the endpoints of all listed models together. Keep every other field of the worker's provider routing object (`require_parameters`, `quantizations`, `preferred_*`). The served model is in the response body `model` (and in the generation record). The docs say OpenRouter does not go outside the list, but this is not yet confirmed by a live call, so R1 stays mandatory. Accept either the plain id or a dated canonical slug of a set member as "in the set". The Auto Router (Shape B) is not used. If the live check in WP9 Phase 2 shows the served model can leave the list, set `OPENROUTER_MODEL_SELECTION_ENABLED` back to `"false"` and use WP12's Naelao-side choice.

### 4.3 Guarantees the code must enforce

- **R1 Served model check.** After every response in `openrouter_select`, the served model must be in the eligible set. If not: record `routing_outside_eligible_set` in the trace, settle at the actual `usage.cost` (or the reservation's maximum if missing), stop using `openrouter_select` for the rest of the run, and continue in manual mode on the cheapest eligible model.
- **R2 Reservation covers the worst case.** Reserve using the highest worst-case cost across the eligible set, not the expected one. The model-level `/models` price is **not** what Naelao pays (WP0 Q4: routed endpoint prices for one model differ by up to 15x). Use the highest price among the endpoints Naelao's routing can reach (allowed quantizations, tools supported), or send `provider.max_price` equal to the price the reservation was built from.
- **R3 Pinned on resume.** A continued or resumed run re-uses the model that served the last committed step unless the cliff logic (§6) explicitly chooses `switch`. (Matches D06.M1.1.d "never switch route on resume" for BYOK and extends it to selection mode.)
- **R4 Visible.** Every step's trace records mode, eligible set ids, served model, and the decision record from §6 if one was made. The final answer never hides that a different model served a step.
- **R5 Manual means manual.** In manual mode the cliff logic may choose `keep` or `compact`, never `switch`.
- **R6 The planner is never rerouted.** A planner request is always manual on the user's chosen model. No code path in this spec changes the planner's model.

### 4.4 Planner speed by plan and independent worker routing (owner decision, 2026-12-11)

`providerRoutingFor({ plan, requestedSpeed }) → { routing, speed, downgraded, reason? }` is a pure function in `packages/billing-core/src/provider-policy.ts`. It never invents a routing object: it returns one of the existing `speed.ts` tiers, so billing multipliers (`priceForSpeed`) stay correct.

| Plan (`normalizeCatalogPlan`) | Can pick a planner speed? | Effective planner speed |
|---|---|---|
| `free` | No | `standard` |
| `growth` (includes `starter` and `pro` through `normalizeCatalogPlan`) | No | `standard` |
| `business` | Yes, any of `standard`, `fast`, `very_fast`, `ultra` | the requested speed (default `standard`) |
| `enterprise` | Yes, any | the requested speed (default `standard`) |

Rules:
- "Free and low plans" means `free` and `growth` (Ruling: `growth` is the lowest paid tier in `PlanTier`; `starter`/`pro` already normalize to it — cost if wrong: one row of the constant changes).
- On `free`/`growth`, a request with any speed other than `standard` is **downgraded to `standard`**, with `downgraded: true` and the reason "Speed choice is available on Business and Enterprise plans." It is never silently upgraded. The API keeps accepting the field so old clients do not break.
- `standard` is today's `OPENROUTER_CHEAPEST_PROVIDER_ROUTING` (cheapest non-4-bit; latency and throughput are preferences only), so free and growth users get the lowest-cost reliable providers, which may be slower. 4-bit endpoints stay excluded at every speed.
- Standard, Fast, Very Fast and Ultra are planner-only. Workers do not receive the planner's requested or effective speed, provider preferences, or `priceForSpeed` multiplier. For platform workers, rank eligible non-4-bit endpoints from the existing Free plan catalog by price, subject to required tool and modality support, explicit endpoint price bounds, and the worker's own available budget. Use actual worker usage and its own applicable pricing for billing. With the worker task, payer, catalog and budget held constant, changing planner speed cannot change the worker's eligible set, routing, or billing policy.
- Keep the table in one exported constant (`PLAN_SPEED_POLICY`) so it can be changed in one place.
- Apply the planner plan-tier restriction only when `PLAN_PROVIDER_POLICY_ENABLED === "true"`. Keep the flag off until the model-free worker isolation regression passes and the owner separately authorizes enabling it. Flag-off rollout compatibility is not evidence that worker isolation is implemented.

---

## 5. Prices (G2 inputs)

### 5.1 Price schedule

```ts
// packages/billing-core/src/context-price.ts
export interface PriceTier {
  fromInputTokens: number;      // inclusive; first tier is 0
  inUsdPer1M: number;
  outUsdPer1M: number;
  cacheReadUsdPer1M?: number;   // absent = no cache discount assumed
}
export interface PriceSchedule { model: string; tiers: PriceTier[]; source: "catalog" | "snapshot" | "fixture"; observedAt: string }
```

Rules: tiers sorted by `fromInputTokens`, first is 0. OpenRouter applies a higher-price override when prompt tokens are **strictly greater than** its `min_prompt_tokens`, so a catalog override with `min_prompt_tokens: N` becomes `fromInputTokens: N + 1` (WP0). Some prices change by time of day and weekday (`utc_start`, `utc_end`, `utc_days`); a `PriceSchedule` has no time field, so it is always resolved **for the request instant** (UTC) and is valid only for that request. Also: all numbers finite and ≥ 0, at most 4 tiers. Anything else → `invalid_price_schedule`. Which tier applies is decided by the **total input tokens of the request** (assumption: this is how tiered providers bill; verify in WP0 per model). A one-tier schedule is built from today's `promptPriceUsdPerToken` / `completionPriceUsdPerToken`.

**Verified by WP0:** `/models` exposes `pricing.input_cache_read` (342 of 473 models on 2026-12-11) and higher prices above an input size through `pricing.overrides[]` with `min_prompt_tokens` (82 of 473). Tiers therefore come from the live catalog, not a snapshot. Cache-write prices exist for some models; they are not modeled (cache writes are counted at the full input price, which over-estimates and is safe).

### 5.2 Cost of one request

`requestCostMicroUsd(schedule, { inputTokens, cachedInputTokens, outputTokens })`:

- tier = last tier with `fromInputTokens ≤ inputTokens`
- uncached = `inputTokens − cachedInputTokens`
- cost = `uncached × in + cachedInputTokens × (cacheRead ?? in) + outputTokens × out` (per-token prices = per-1M / 1e6), result in micro-USD, rounded **up** (`Math.ceil`), same rounding as `usdToMicro`.
- Worst case = same formula with `cachedInputTokens = 0` and `outputTokens = max_tokens`.

`nextCliff(schedule, inputTokens) → number | null` returns the next tier's `fromInputTokens`, or null.

---

## 6. The cliff decision (G2, G3)

### 6.1 When it runs

Before each `reasoner.decide` call in `loop.ts`, compute the projected input tokens of the next request. Run `decideContextAction` only when **either**:

- the projected input crosses `nextCliff` of the current model's schedule, or
- the projected request's worst-case cost would exceed the inherited budget's remaining amount.

Otherwise do nothing (zero overhead on ordinary steps).

For a **planner** step, `eligible` is always empty, so the only options are `keep` and `compact` (R6). For a **worker** step, `eligible` is the worker pool's eligible set from §4.1.

### 6.2 Inputs and output

```ts
// workers/agents/src/script-engine/context-cliff.ts
export interface CliffInput {
  mode: "manual" | "openrouter_select";
  current: { model: string; schedule: PriceSchedule; windowTokens: number };
  eligible: Array<{ model: string; schedule: PriceSchedule; windowTokens: number }>; // excludes current
  contextTokens: number;            // projected input of the next request
  cachedFraction: number;           // 0..1, measured from the last response's cached_input_tokens / input_tokens
  growthPerStepTokens: number;      // median input growth over the last 3 steps; 0 if fewer
  outputPerStepTokens: number;      // median output over the last 3 steps; max_tokens if none
  remainingSteps: { estimate: number; confident: boolean }; // from the committed plan: open steps; else unknown → {estimate: 5, confident:false}
  compaction: { summaryCallMicroUsd: number; compactedTokens: number; redoSteps: number };
  limits: { remainingBudgetMicroUsd: number; perCallMaxInputTokens: number };
  margin?: number;                  // default 0.15
}
export interface CliffOption { action: "keep" | "compact" | "switch"; model: string; totalMicroUsd: number; feasible: boolean; reason?: string }
export interface CliffDecision { chosen: CliffOption; options: CliffOption[]; clarity: "clear" | "unclear"; reasons: string[] }
```

### 6.3 Option costs (all deterministic)

For `k = remainingSteps.estimate` future steps, step `i` (1..k) has input `C_i = start + (i−1) × growth`:

- **keep** on current model: `Σ requestCost(current, C_i)` with `start = contextTokens`; cached input = `cachedFraction × C_i` for i ≥ 2, `cachedFraction × contextTokens` for i = 1.
- **compact** on current model: `summaryCallMicroUsd + redoSteps × avgStepCost + Σ requestCost(current, C_i)` with `start = compactedTokens` and **cache = 0 for step 1** (compaction rewrites the prefix), `cachedFraction` after.
- **switch** to each eligible model `m`: `Σ requestCost(m, C_i)` with `start = contextTokens` and **cache = 0 for step 1** (a new model has no cache), `cachedFraction` after. Only offered in `openrouter_select` mode (R5).

An option is **infeasible** if any step's input exceeds the model window or `perCallMaxInputTokens`, or its total exceeds `remainingBudgetMicroUsd`. Infeasible options stay in `options` with a reason but are never chosen.

Choice: the feasible option with the lowest total; ties go `keep` > `compact` > `switch` (fewest moving parts). If none is feasible: choose `compact` with `feasible: false` and reason `no_feasible_option`, and the loop takes its existing budget path (`assessBudget` → final step / `awaiting_budget_approval`); the cliff code never raises a budget.

Clarity: `clear` when `remainingSteps.confident` is true **or** the runner-up's total is more than `margin` above the winner's; otherwise `unclear`.

### 6.4 The judge (only for `unclear`, only if enabled)

- Enabled only when flag `CONTEXT_CLIFF_JUDGE_ENABLED === "true"` and a `FastDecisionGateway` is configured.
- The judge sees `buildCliffSummary(input, decision)` and nothing else: goal title (≤ 200 characters, truncated), steps done, open plan steps (titles only, ≤ 5, ≤ 80 characters each), and for each **feasible** option its action, model label and total cost in USD to 4 decimals. **No conversation, no tool output, no memory, no file contents, no user identifiers.** Hard cap 1,500 characters; over the cap → skip the judge.
- Call `gateway.choice({ state: summary, instructions, criteria: { keep, compact, switch } restricted to feasible options, policyCode: "context_cliff_v1" })`.
- **Clamp:** the judge's answer is used only if it names a feasible option. Anything else (infeasible, error, timeout, 429, refusal, missing usage) → keep the deterministic choice and record `judge_ignored:<reason>`.
- The judge call itself must be admitted by the existing Decisions reservation path; if not admitted, skip it.

---

## 7. Trimming redundant tool output (G4, rules first)

Add an **opt-in** option to `compactSteps` (default off, so today's bytes and cache-layout tests do not change):

- `dedupeObservations: true` → when a step's tool name, canonical params (keys sorted) and output hash equal an earlier step's, render its observation as `[same output as step N]` instead of repeating it. Failed steps are never deduplicated (their errors stay visible).
- A `Read` of a path whose output hash equals the last `Read` of the same path → `[unchanged since step N]`.
- Hash: SHA-256 of the canonical JSON of the output, truncated to 16 hex characters, computed synchronously with an existing helper if one exists in the agents worker, else a small FNV-1a function in the same file (no new dependency).
- Must keep the digest append-only so the prompt prefix stays stable (D06.M2.5, D06.M2.8).

---

## 8. Configuration and flags

| Name | Where | Default | Effect |
|---|---|---|---|
| `CONTEXT_COST_ROUTING_ENABLED` | Agents env (`workers/agents/wrangler.toml` vars) | `"false"` in every env | Runs §6 decisions and §7 dedupe in the loop. |
| `OPENROUTER_MODEL_SELECTION_ENABLED` | Agents env | `"false"` in every env | Permits `openrouter_select` (§4.2). |
| `CONTEXT_CLIFF_JUDGE_ENABLED` | Agents env | `"false"` in every env | Permits the judge (§6.4). |
| `PLAN_PROVIDER_POLICY_ENABLED` | Agents env | `"false"` in every env | Applies the §4.4 provider policy by plan tier. |
| `modelSelection` | `RunLoopOptions` in `loop.ts` (new optional field `"manual" \| "auto"`) | `"manual"` | Per-run choice. Source of the value (product config / request) is wired in a later, separately reviewed change. |

Adding a flag with value `"false"` is in scope. **Turning any flag on, in any environment, needs the owner's approval** (CLAUDE.md authorization gates).

---

## 9. Work packages

Each package is one PR-sized change. "Tests first" means: create the test file, run it, see it fail.

### WP0 — Verify the assumptions (research only, model-free)

- **Read first:** §3, §4.2, §5.1.
- **Files:** create `docs/research/context-cost-routing-verification.md`.
- **Do:** read OpenRouter's public docs and the public `GET https://openrouter.ai/api/v1/models` response (no key, no inference). Answer, with the source URL and date for each:
  1. Is there a request shape that restricts OpenRouter's model choice to a caller list? Exact JSON. Does it combine with the `provider` routing object and `require_parameters`?
  2. Does the response name the served model? Where (body `model`, headers, generation API)?
  3. Which `/models` pricing fields exist (cache read, cache write, tiered/long-context)? Paste one real example entry per field.
  4. For each model in `ALLOWED_MODELS` and the free plan's catalog: context length, single or tiered price, tier boundaries, cache-read price.
  5. Is the GLM entry's context window equal to `MODEL_CONTEXT_WINDOWS` (1,048,576)?
- **Output:** the doc, plus a fixture `workers/agents/src/shared/__fixtures__/openrouter-models-pricing.json` with 3–6 trimmed real `/models` entries (one tiered if any exists, one with cache price, one plain). Check whether `__fixtures__` is the convention in that folder; if another fixture folder exists nearby, use it.
- **Acceptance:** every question answered or marked "not found"; each answer labeled `catalog evidence` (not live inference).
- **Non-goals:** no inference call, no API key, no code change.
- **Approval:** none (public catalog read).

### WP1 — Price schedule and request cost (pure)

- **Read first:** §5.
- **Files:** create `packages/billing-core/src/context-price.ts`, `packages/billing-core/src/context-price.test.ts`; add one export line to `packages/billing-core/src/index.ts`.
- **Inputs/outputs:** §5.1 types; functions `validatePriceSchedule(s) → PriceSchedule` (throws `invalid_price_schedule:<why>`), `singleTierSchedule(model, inUsdPerToken, outUsdPerToken, source, observedAt)`, `requestCostMicroUsd(schedule, usage)`, `worstCaseRequestMicroUsd(schedule, inputTokens, maxOutputTokens)`, `nextCliff(schedule, inputTokens)`.
- **Tests first:**
  - one-tier: 10,000 in / 1,000 out at $0.15/$0.50 per 1M → 2,000 micro-USD exactly.
  - two tiers (0 and 200,000): 199,999 tokens uses tier 1; 200,000 uses tier 2 for **all** input.
  - cached tokens use `cacheReadUsdPer1M`; without it, cached tokens are billed at full input price.
  - rounding is always up (1 token at $0.15/1M → 1 micro-USD).
  - `nextCliff` returns 200,000 below it, null at/above the last tier.
  - invalid: unsorted tiers, first tier not 0, negative or NaN price, 5 tiers, `cachedInputTokens > inputTokens` → throw.
  - property (100 random cases): cost is non-decreasing in input tokens within a tier and in output tokens.
- **Non-goals:** no fetching, no catalog parsing.
- **Approval:** none.

### WP2 — Parse tier and cache prices from the catalog

- **Read first:** §5.1, and WP0's output doc.
- **Depends on:** WP0, WP1.
- **Files:** `workers/agents/src/shared/openrouter-model-catalog.ts` (add optional `priceSchedule?: PriceSchedule` to `OpenRouterModelCandidate`; fill it in the existing parse loop near the `pricing` read), `workers/agents/src/shared/openrouter-model-catalog.test.ts` (exists; add cases).
- **Do:** build the schedule from `pricing.prompt`, `pricing.completion`, `pricing.input_cache_read` and `pricing.overrides[]` (WP0 Q3). Map `min_prompt_tokens: N` to `fromInputTokens: N + 1`. Apply overrides in order, later entries win per key, absent keys inherit the base price. Resolve time-window overrides (`utc_start`, `utc_end`, `utc_days`) for a `now` argument, so the schedule is valid for that instant only. Skip an override that has any condition field you do not recognise and mark the candidate's schedule invalid. For the worst-case price, also read `GET /api/v1/models/{id}/endpoints` filtered by Naelao's allowed quantizations and tool support, and keep the highest routed prices as `worstCase` on the candidate (R2). Invalid → leave `priceSchedule` undefined (never guess).
- **Tests first:** each entry in `workers/agents/src/shared/__fixtures__/openrouter-models-pricing.json` (from WP0) parses to the expected schedule; an override with `min_prompt_tokens: 100000` gives a tier from 100,001; a time-window override applies inside its UTC window and not outside it; an unknown condition field → schedule undefined; the endpoint worst case uses the most expensive allowed endpoint, never a 4-bit one; endpoint responses come from a small recorded fixture you add next to WP0's, served by a mocked `fetch` (no network); a malformed tier → `priceSchedule` undefined and the rest of the candidate unchanged; existing fields (`promptPriceUsdPerToken` etc.) unchanged for every fixture.
- **Non-goals:** do not change `isOpenRouterPlannerCandidate` or any admission rule.
- **Approval:** none.

### WP3 — Inherited budget (pure)

- **Read first:** §2 (Inherited budget).
- **Files:** create `packages/billing-core/src/inherited-budget.ts` and its test; one export line in `index.ts`.
- **Function:** `childBudgetMicroUsd({ parentRemainingMicroUsd, parentHeldByOtherChildrenMicroUsd, childCapMicroUsd? }) → number` = `max(0, min(parentRemaining − heldByOthers, childCap ?? Infinity))`. Integer in, integer out; non-finite or negative input → throw `invalid_inherited_budget`.
- **Tests first:** child never exceeds parent remaining; two children sharing a parent cannot jointly exceed it when each subtracts the other's hold; cap smaller than remaining wins; zero remaining → 0; NaN → throws.
- **Non-goals:** no wiring into `goal-credit-ceiling.ts` yet (WP7 does that read-only).
- **Approval:** none.

### WP4 — Eligible set (pure)

- **Read first:** §2, §4.0, §4.1, §5.2.
- **Depends on:** WP1, WP3.
- **Files:** create `workers/agents/src/script-engine/eligible-models.ts` and `eligible-models.test.ts`.
- **Function:** `eligibleModels({ plan, payer, pinnedModel, candidates: OpenRouterModelCandidate[], need: { modalities, parameters, contextTokens, maxOutputTokens }, inheritedBudgetMicroUsd, priceCeiling?: { inUsdPerToken, outUsdPerToken }, now }) → { models, excluded }` exactly as §4.1. BYOK payer → `models` = the pinned model only (if it passes checks 2–8), everything else excluded `payer_mismatch`. Add `role: "planner" | "worker"`: `planner` → return `{ models: [pinnedModel], excluded: [] }` without running the checks (R6).
- **Tests first:** one test per exclusion reason in §4.1 (nine tests), in order, each proving the **first** failing reason is the one reported; ordering by worst-case cost then id; cap at 5; BYOK case; empty candidate list → `models: []`; stale evidence (older than the freshness rule in `isOpenRouterPlannerCandidate`) excluded; a model outside `PLAN_CATALOG_DATA.free` is excluded `not_in_worker_pool` even on the enterprise plan; `role: "planner"` returns only the pinned model; every model in today's free catalog passes check 2 on every plan (loop over `CATALOG_PLANS`).
- **Non-goals:** no network, no flag reads.
- **Approval:** none.

### WP5 — Redundant tool output trimming

- **Read first:** §7.
- **Files:** `workers/agents/src/script-engine/step-context.ts` (add optional `dedupeObservations?: boolean` to `StepContextLimits`, default absent = off), `workers/agents/src/script-engine/step-context.test.ts`.
- **Do:** §7.
- **Tests first:** identical successful output twice → second rendered as `[same output as step N]`; identical **failed** output twice → both shown; same `Read` path unchanged → `[unchanged since step N]`, changed → full output; option off → byte-identical output to today for the existing test cases; rendered digest for steps 1..n is a prefix of the digest for steps 1..n+1 (append-only).
- **Also run:** `reasoner-cache-layout.test.ts` must still pass unchanged.
- **Non-goals:** do not change `DEFAULT_STEP_CONTEXT_LIMITS`, `TOOL_OUTPUT_TOKEN_LIMIT` or `tool-output.ts`.
- **Approval:** none.

### WP6 — Cliff decision (pure)

- **Read first:** §5.2, §6.1–§6.3.
- **Depends on:** WP1.
- **Files:** create `workers/agents/src/script-engine/context-cliff.ts` and `context-cliff.test.ts`.
- **Do:** §6.2 and §6.3 exactly. Export `decideContextAction(input): CliffDecision` and `shouldCheckCliff({ schedule, projectedInputTokens, worstCaseMicroUsd, remainingBudgetMicroUsd }): boolean` (§6.1).
- **Tests first (fixtures with round numbers so totals can be checked by hand):**
  - **Nearly done → keep:** 1 remaining step (confident), crossing a cliff where tier 2 costs 2× → `keep` wins over `compact` because compaction's summary call + 1 redo step costs more than the premium.
  - **Long way to go → compact:** 20 remaining steps, same schedule → `compact` wins.
  - **Switch only in select mode:** a cheaper eligible model wins in `openrouter_select`; in `manual` the same input never returns `switch` (R5).
  - **Cache matters:** with `cachedFraction = 0.9` and a cache-read price, `keep` wins a case that `compact` wins at `cachedFraction = 0`.
  - **Infeasible:** keep exceeds window → keep infeasible with reason; all infeasible → `no_feasible_option`, `feasible: false`.
  - **Budget:** an option over `remainingBudgetMicroUsd` is never chosen even if cheapest per token.
  - **Clarity:** totals within 15% and not confident → `unclear`; confident → `clear`.
  - **Ties:** equal totals → `keep`.
  - property (200 random inputs): chosen option is feasible or `no_feasible_option`; chosen total ≤ every other feasible total.
- **Non-goals:** no I/O, no judge.
- **Approval:** none.

### WP7 — Wire rules into the loop (flagged off)

- **Read first:** §4.0, §4.3, §6, §7, §8.
- **Depends on:** WP3–WP6.
- **Files:** `workers/agents/src/script-engine/loop.ts` (before `reasoner.decide`, near the `compactSteps` call ~line 1455), `workers/agents/src/script-engine/loop-budget.ts` only if a helper is needed to read remaining budget, plus a new test `workers/agents/src/script-engine/context-cost-loop.test.ts`. Read any nested `AGENTS.md` on the path first (none under `workers/agents/` at the baseline).
- **Do:** when `env.CONTEXT_COST_ROUTING_ENABLED === "true"`:
  1. pass `dedupeObservations: true` to `compactSteps`;
  2. compute projected input (existing estimators), call `shouldCheckCliff`; if true call `decideContextAction`;
  3. `compact` → call `squeezeStepLimits` (existing) for this step; `keep` → no change; `switch` → only for a **worker** step in `openrouter_select` mode, set the next request's pinned model to the chosen one (R3 applies after);
  4. record the full `CliffDecision` in the trace (`pushTrace`) and one line in `notes`.
  With the flag absent or `"false"`, behaviour and request bytes are unchanged.
- **Tests first (mocked reasoner, no network):** flag off → request bodies byte-identical to a recorded baseline for a 6-step fixture run; flag on + cliff crossed with 1 step left → no compaction and the trace contains `keep`; flag on + 20 steps left → `squeezeStepLimits` applied once; flag on + manual mode → never switches; flag on + planner step → never switches, even in auto mode with a cheaper eligible model available; budget exhausted → existing `assessBudget` path runs, no raise.
- **Non-goals:** do not touch `reasoner.ts` dispatch, reservations or `ai-client.ts`.
- **Approval:** adding the flag as `"false"` to `wrangler.toml` is in scope; **enabling it anywhere needs the owner**.

### WP8 — OpenRouter selection body and served-model check (flagged off; WP0 confirmed Shape A)

- **Read first:** §4.0, §4.2, §4.3, and WP0's answers to questions 1 and 2.
- **Depends on:** WP0 (done: Shape A), WP4, WP7.
- **Files:** `workers/agents/src/shared/ai-client.ts` (`buildUniversalBody` gains optional `selection?: { eligible: string[] }`; `normalizeUniversalResponse` / `parseUniversalStream` expose the served model), `workers/agents/src/script-engine/reasoner.ts` (pass the eligible set; reserve with the worst case across it, R2; enforce R1), tests `workers/agents/src/shared/ai-client-selection.test.ts` and `workers/agents/src/script-engine/reasoner-selection.test.ts`.
- **Tests first:** no `selection` → body byte-identical to today; with `selection` → body has `models` (the eligible ids, no `model` field) and `provider.sort` equal to `{ by: "price", partition: "none" }`, with every other provider field unchanged; a served `model` that is a dated slug of a set member counts as in the set; BYOK → `selection` ignored; planner step → `selection` ignored and body unchanged; response served model outside the set → `routing_outside_eligible_set` recorded, run continues in manual on the cheapest eligible model; reservation amount equals the max worst case across the set; resumed run keeps the last served model (R3).
- **Non-goals:** no change to `OPENROUTER_CHEAPEST_PROVIDER_ROUTING`, no change to retry policy.
- **Approval:** enabling `OPENROUTER_MODEL_SELECTION_ENABLED` anywhere needs the owner. No live calls in this package.

### WP9 — Benchmark: cost per successful run

- **Read first:** §1 (G4), §10, §11.
- **Depends on:** WP7 (WP8 optional).
- **Files:** create `scripts/qa/context-cost-benchmark.mjs` and `scripts/qa/context-cost-benchmark.test.mjs`; results go to `docs/quality/benchmarks/context-cost-<date>.json`.
- **Metric:** cost per successful run = Σ `usage.cost` of all runs in an arm ÷ number of runs whose objective check passed. Also report success rate, input/cached/output tokens, decisions taken, judge calls and judge overrides.
- **Arms:** A baseline (all flags off) · B rules (`CONTEXT_COST_ROUTING_ENABLED`) · C rules + judge · D rules + selection (only if WP8 built).
- **Phase 1 (T1, free):** replay recorded fixture runs through the loop with a mocked reasoner that returns recorded usage, so the arithmetic and decision logic are measured with no spend. Use the D06-B2 task set as the source of tasks.
- **Phase 2 first call (one request, test model pool of two):** confirm WP0's three open points before any arm runs: the served `model` is always a listed id, its exact form (plain id or dated slug), and which price `sort: { by: "price", partition: "none" }` ranks by when a listed model has overrides. Record the answers in the WP0 doc as `staging-live` or `local-live` evidence.
- **Phase 2 (T3, paid, approved within the allocations below):** the same 10 tasks × n=3 per arm on the test model through the NQA02 gate, admitted against the `glm` allocation (and `decisions` for arm C) in `scripts/qa/spend-ledger.mjs`. Arm D runs only if WP8 was built.
- **Decision rule (G4):** ship the judge only if arm C beats arm B on cost per successful run by more than the run-to-run spread and success rate does not drop. Otherwise the judge stays off and the result is recorded.
- **Tests first:** the script refuses to run Phase 2 without an explicit `--max-usd` and an open ledger reservation (same pattern as `run-openrouter-routing-probe.mjs`); metric arithmetic on a fixture; a run with failed objective check is counted in cost but not in successes.
- **Approval:** Phase 2 arms A–C are approved to draw from the shared $2 campaign's `glm` and `decisions` allocations (§12, D2), through the NQA02 gate and `scripts/qa/spend-ledger.mjs`, stopping at those allocations. Arm D's non-test-model calls draw from the same `glm` allocation under the Part 14 model-under-test exception, which the owner's decision covers for this benchmark only.

### WP10 — Judge adapter (only after WP9 Phase 1, flagged off)

- **Read first:** §6.4.
- **Depends on:** WP6, WP9 Phase 1.
- **Files:** create `workers/agents/src/script-engine/context-cliff-judge.ts` and its test; a 5-line call site in `loop.ts` guarded by `CONTEXT_CLIFF_JUDGE_ENABLED`.
- **Do:** §6.4: `buildCliffSummary` and `adviseContextAction(gateway, input, decision) → CliffDecision`.
- **Tests first (fake `FastDecisionGateway`):** summary never contains conversation text, tool output or user ids (feed a fixture with a planted secret string and assert it is absent); summary ≤ 1,500 characters for a long goal; judge picks a feasible option → used; picks an infeasible one → ignored with reason; throws/times out → deterministic choice; `clear` decisions never call the gateway (call count 0).
- **Approval:** enabling the flag needs the owner. Live judge calls happen only inside WP9 Phase 2 arm C, against the `decisions` allocation.

### WP11 — Planner provider policy by plan tier (pure, then flagged wiring)

- **Read first:** §4.4, §8.
- **Depends on:** none (can run any time after WP0).
- **Files:** create `packages/billing-core/src/provider-policy.ts` and `provider-policy.test.ts`; one export line in `packages/billing-core/src/index.ts`. Wiring (second commit): `workers/agents/src/index.ts` where `effectiveSpeed` is computed (~line 2724) so the downgrade happens once at the edge, plus `workers/agents/src/do/NaelaoAgentDO.ts` where `runSpeed` is read (~8756) as defence in depth, both behind `PLAN_PROVIDER_POLICY_ENABLED`. Use the plan tier the request already resolves for model access in that handler; do not add a new lookup. Constrain the effective speed and multiplier to planner requests; worker requests use the independent policy in §4.4. Reconcile the existing flagged wiring before enabling it.
- **Function:** §4.4 `providerRoutingFor({ plan, requestedSpeed })`, using `normalizeCatalogPlan`, `SPEED_LEVELS` and `openRouterRoutingForSpeed`. The table lives in one exported constant so the owner can change it in one place.
- **Tests first:** every row of the §4.4 table; `free` + requested `ultra` → `standard`, `downgraded: true`, reason set; `growth`, `starter` and `pro` + `fast` → `standard`, downgraded; `business` + `ultra` → `ultra`, not downgraded; `enterprise` + no speed → `standard`; unknown plan string → treated as `free` (matches `normalizeCatalogPlan`); at fixed worker task, payer, catalog and budget, change a `business` planner from Standard to Ultra and assert the worker's eligible set, serialized provider routing and billing multiplier are unchanged; planner routing deep-equals `openRouterRoutingForSpeed(speed)` and still excludes 4-bit; flag off → `NaelaoAgentDO` passes today's routing unchanged (wiring test).
- **Non-goals:** no new routing objects, no change to `speed.ts` prices or multipliers, no UI.
- **Approval:** the policy itself is decided (§12, D5). Enabling `PLAN_PROVIDER_POLICY_ENABLED` in an environment needs the owner.

### WP12 — Worker pool from the free-plan catalog (flagged off)

- **Read first:** §4.0, §4.1.
- **Depends on:** WP4.
- **Files:** `workers/agents/src/do/NaelaoAgentDO.ts` (the `selectWorkerModel` call ~line 5577), `workers/agents/src/script-engine/worker-model-routing.ts` (only if a small adapter is needed), test `workers/agents/src/script-engine/worker-pool-free-catalog.test.ts`.
- **Do:** when `CONTEXT_COST_ROUTING_ENABLED === "true"` and the worker's payer is `platform`, build `workerModelCandidates` from `planModelCatalog("free")` joined with fresh live catalog evidence, and pass them as the pool with `selectionMode: "automatic"`, so the existing cheapest-first logic in `selectWorkerModel` chooses inside the free catalog. Keep `resolveWorkerModel`'s fallback (`OPENROUTER_WORKING_MODEL`) when no candidate has fresh evidence. Keep the existing owner-configured pool if one is set (owner config wins). This package is the Naelao-side pick (cheapest eligible pool model). Once WP8 lands, the same eligible set is sent to OpenRouter and OpenRouter picks inside it; this package's choice becomes the pinned model for `manual` mode and the fallback when selection is unavailable.
- **Tests first:** flag off → `selectWorkerModel` receives exactly today's arguments; flag on → every candidate passed is in `PLAN_CATALOG_DATA.free`; a candidate without fresh evidence is not passed; owner-configured pool present → unchanged; BYOK/private/local → unchanged; returned `downgraded`/`reason` stays visible in the trace.
- **Non-goals:** no change to planner model resolution; no change to catalog contents.
- **Approval:** enabling the flag needs the owner.

### Package table

| # | Package | Main files | Depends on | Cost class |
|---|---|---|---|---|
| WP0 | Verify assumptions | `docs/research/context-cost-routing-verification.md`, pricing fixture | — | catalog read |
| WP1 | Price schedule + cost | `packages/billing-core/src/context-price.ts` | — | T0 |
| WP2 | Parse tier/cache prices | `workers/agents/src/shared/openrouter-model-catalog.ts` | WP0, WP1 | T1 |
| WP3 | Inherited budget | `packages/billing-core/src/inherited-budget.ts` | — | T0 |
| WP4 | Eligible set | `workers/agents/src/script-engine/eligible-models.ts` | WP1, WP3 | T0 |
| WP5 | Redundant output trimming | `workers/agents/src/script-engine/step-context.ts` | — | T0 |
| WP6 | Cliff decision | `workers/agents/src/script-engine/context-cliff.ts` | WP1 | T0 |
| WP7 | Loop wiring (off) | `workers/agents/src/script-engine/loop.ts` | WP3–WP6 | T1 |
| WP8 | Selection body (off, conditional) | `ai-client.ts`, `reasoner.ts` | WP0, WP4, WP7 | T1 |
| WP9 | Benchmark | `scripts/qa/context-cost-benchmark.mjs` | WP7 | T1, then T3 with approval |
| WP10 | Judge (off) | `context-cliff-judge.ts` | WP6, WP9 P1 | T1 |
| WP11 | Planner provider policy by plan | `packages/billing-core/src/provider-policy.ts`, then `NaelaoAgentDO.ts` wiring | — | T0, then T1 |
| WP12 | Worker pool = free catalog (off) | `NaelaoAgentDO.ts` (~5577) | WP4 | T1 |

WP1, WP3, WP5 and WP11 (pure part) can run in parallel (disjoint files).

---

## 10. Gates and tests

| Gate | Proves |
|---|---|
| **K1 bytes unchanged** | With every flag off, recorded request bodies for the 6-step fixture are byte-identical before and after WP5–WP8. |
| **K2 budget never raised** | Property test across WP4/WP6/WP7: no path increases a reservation, goal ceiling or inherited budget. |
| **K3 eligible means eligible** | Every model sent or served is in the eligible set; violations are caught (R1). |
| **K4 manual means manual** | In manual mode the served model never changes within a run except by an explicit owner-configured fallback already in the code. |
| **K5 judge sees little** | Planted-secret test: no conversation, tool output or identifiers reach the judge. |
| **K6 cost per successful run** | WP9 Phase 1 report exists; Phase 2 runs only within the approved allocations (§12, D2). |

---

## 11. What still needs Phillip's approval

| Action | Why |
|---|---|
| Turning on `CONTEXT_COST_ROUTING_ENABLED`, `OPENROUTER_MODEL_SELECTION_ENABLED`, `CONTEXT_CLIFF_JUDGE_ENABLED` or `PLAN_PROVIDER_POLICY_ENABLED` in any environment, staging included | Rollout flags (CLAUDE.md gates). |
| Any paid call beyond WP9 Phase 2's approved allocations, or after those allocations are used up | Shared $2 campaign cap. |
| Raising `MAX_REASONER_INPUT_TOKENS` | Changes D06.M2.6. |
| A user-visible manual/auto control | Out of scope here; needs its own UI work. |
| Any secret, production deploy or production flag | Not needed by any package. |

---

## 12. Owner decisions (2026-12-11) and remaining constraints

### Decided

| # | Decision | Effect on this spec | Master spec change |
|---|---|---|---|
| D1 | OpenRouter picks models **only for workers**, from Naelao's selected cheap pool. The planner uses the model the user selected, or the default when none is selected. | §4.0, §4.2, R6. | D06.0 promise amended; D06.M1.1.b notes the default. |
| D2 | Paid benchmark calls may draw from the shared $2 campaign (`glm` and `decisions` allocations). | WP9 Phase 2 is approved within those allocations. | Part 15.5 note. |
| D3 | Trimming repeated tool output comes first; the price-cliff logic comes later, accepting that the 32k per-call ceiling limits its effect today. | Package order (WP5 before WP6/WP7). | None. |
| D4 | Workers **do not inherit** the planner's model. Each worker uses a model picked from the cheap pool. The pool is the free-plan catalog (`PLAN_CATALOG_DATA.free`) on every plan. | §4.0, §4.1 check 2, WP12. | D06.M1.1.d contract replaced. |
| D5 | Only planners have speed tiers. Free and growth planners use Standard; business and enterprise planners can pick any tier. Workers use independent price-first routing and billing without inheriting planner speed. | §4.4, WP11. Replaces the earlier proposed table. | New D06.M1.2.b contract. |

### Constraints (no decision needed; the packages already respect them)

| Constraint | Source | How this spec respects it |
|---|---|---|
| `buildUniversalBody` sends one model and no cross-provider failover today | `ai-client.ts` | WP8 adds the worker selection body only behind a flag; planner bodies never change. |
| Test model rule | CLAUDE.md, N5 | Arms A–C use the test model; arm D uses the pool under D2 only. |
| NQA02 is for audit/test spend; production budgets are D10 reservations; wallet stays in shadow mode | `audit-spend-gate.ts`; D10.M3, D10.M6.3 | Inherited budget reads reservations and `goal-credit-ceiling.ts`; no wallet change. |
| System One is the existing advisory client | Part 16.1, `fast-decision.ts` | WP10 reuses it. |
| Economy worker price cap | `isWorkerPriceAllowed` | §4.1 check 9 applies the same caps ($0.15 / $0.60 per 1M) to every pool model, at the price tier the request would use. On 2026-12-11 (WP0 Q4) this excludes Ling 3.1 Flash at any size, Haiku 5.5 above 100,000 prompt tokens and GPT-6 Luna above 272,000. The 2026-11-30 snapshot floors were partly 4-bit endpoints and are not used. |
| Context windows are unverified | `models.ts` | WP0 checks them; the cliff code uses fresh catalog evidence when present. |
| Caller-pays and guest model (decision 5) | Part 1.2; D10.M5.2 | Guest model rules govern the planner. Workers keep the resolved payer; WP12 tests it. |
| BYOK, private and local routes | `resolveWorkerModel`, `authorizedFailoversForModel` | Unchanged: no pool, no selection. |

## 13. Master spec and queue links

- Master spec Part 0.1 links this spec as the approved target for worker model routing, planner speed by plan and context-cost decisions (2026-12-11).
- Master spec D06.0, D06.M1.1.b, D06.M1.1.d, D06.M1.2.b and Part 15.5 carry the decisions in §12.
- The implementation queue has one entry, "Queued / ready — Context-cost routing", which is where checkpoints go.

---

## Sources

Repo (`b2d2657`): `packages/billing-core/src/{models.ts,openrouter-plan-catalog.ts,openrouter-plan-catalog.data.ts,speed.ts,audit-spend-gate.ts,index.ts}`, `packages/entitlements/src/index.ts`, `workers/agents/src/index.ts` (speed parsing), `workers/agents/src/do/NaelaoAgentDO.ts` (speed routing, worker selection), `packages/agent-sdk/src/fast-decision.ts`, `workers/agents/src/shared/{ai-client.ts,openrouter-model-catalog.ts,audit-gate.ts}`, `workers/agents/src/script-engine/{loop.ts,loop-budget.ts,reasoner.ts,request-context-budget.ts,step-context.ts,tool-output.ts,worker-model-routing.ts}`, `workers/agents/src/goal-credit-ceiling.ts`, `scripts/qa/{spend-ledger.mjs,run-openrouter-routing-probe.mjs}`, `docs/specs/naelao-master-spec.md` (Parts 0, 10.C D06, 10.D D10, 14, 15.5, 16.1, 22.4).

External, to verify in WP0 (not relied on): [OpenRouter Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router), [How OpenRouter model routing works](https://openrouter.ai/blog/insights/model-routing/), [OpenRouter models API](https://openrouter.ai/docs/api-reference/models/get-models), [OpenRouter prompt caching](https://openrouter.ai/docs/features/prompt-caching).
