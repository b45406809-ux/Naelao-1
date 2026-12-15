# Context-cost routing WP0: OpenRouter verification

**Package:** WP0 of the [context-cost routing spec](../specs/naelao-context-cost-routing-spec.md) (§9).
**Date:** 2026-12-11, catalog read at about 11:44 UTC.
**Evidence label:** every answer here is `catalog evidence`: OpenRouter's public docs, its public OpenAPI file and
its public, keyless `GET /api/v1/models` and `GET /api/v1/models/{id}/endpoints` responses. No API key was used and
no inference call was made. Nothing here is `staging-live` or `production-live`. Where the docs promise a behaviour
that only a live call could confirm, the answer says so.
**Fixture:** [`workers/agents/src/shared/__fixtures__/openrouter-models-pricing.json`](../../workers/agents/src/shared/__fixtures__/openrouter-models-pricing.json),
five trimmed real `/models` entries (see §6).
**Ruling:** the fixture goes in a new `workers/agents/src/shared/__fixtures__/` folder, as the spec names. The only
fixture folder nearby is `workers/agents/src/channels/fixtures/`, which belongs to the channels code, not to
`shared/` — cost if wrong: one file moves and WP2's import path changes.

## Summary for the packages that depend on this

| Spec assumption | Result | Effect |
|---|---|---|
| §4.2: a request shape restricts OpenRouter's choice to a caller list | **Yes, two shapes** (Q1). Recommended: the `models` array with `provider.sort = { by: "price", partition: "none" }` | WP8 may be built. It stays conditional on a live check of R1 (§7). |
| §4.2: the response names the served model | **Yes**: body `model`, and `model` + `provider_name` from `GET /api/v1/generation?id=` (Q2) | R1 can be enforced. The id format still needs one live check (§7). |
| §5.1: `/models` exposes cache-read prices | **Yes**: `pricing.input_cache_read` (342 of 473 models) | WP2 parses it. |
| §5.1: `/models` exposes a higher price above an input size | **Yes**: `pricing.overrides[]` entries with `min_prompt_tokens` (82 of 473 models) | WP2 builds tiers from the catalog, not a snapshot. |
| §5.1: the tier applies from `fromInputTokens` **inclusive** | **Different**: OpenRouter applies an override when prompt tokens are **strictly greater than** `min_prompt_tokens` | WP2 must set `fromInputTokens = min_prompt_tokens + 1`. |
| (not in spec) | **New**: some prices change by **time of day and weekday** (`utc_start`, `utc_end`, `utc_days`) | `PriceSchedule` (WP1) has no time field. See §5. |
| (not in spec) | **New**: the model-level price is not the price Naelao pays. Routed endpoint prices for one model differ by up to 15x | Worst-case cost should use the most expensive endpoint Naelao's routing allows. See §5. |
| §12: free-catalog floors are within the economy worker cap | **No longer true for one model** today (Ling 3.1 Flash), and long-context tiers break the cap for two more | §4.1 check 9 matters. See Q4. |
| GLM window = 1,048,576 | **Yes** | No change. |

## Q1. Can a request restrict OpenRouter's model choice to a caller list?

**Answer: yes.** OpenRouter documents two request shapes. Both accept a `provider` object that holds
`require_parameters`, `quantizations` and the performance preferences.

### Shape A (recommended): `models` with price sorting across models

Sources (read 2026-12-11): [Model Fallbacks](https://openrouter.ai/docs/guides/routing/model-fallbacks.md),
[Provider Routing, "Advanced Sorting with Partition"](https://openrouter.ai/docs/guides/routing/provider-selection.md),
[OpenAPI](https://openrouter.ai/openapi.json) (`ChatRequest.models`, `ProviderSortConfig`).

The Chat Completions request schema has a `models` array ("Models to use for completion"). With
`provider.sort` set to an object with `partition: "none"`, OpenRouter sorts the endpoints of **all** listed
models together instead of trying the first model's endpoints first. The docs' own example ("Use Case 2: Find
the Cheapest Model Meeting Performance Requirements") is exactly Naelao's case: "OpenRouter will find the
cheapest model and provider across all three models that has at least 50 tokens/second throughput at the p90
level". Applied to Naelao's routing object, the body would be:

```json
{
  "models": ["z-ai/glm-5.3-flash", "deepseek/deepseek-v4.1-flash-1017", "qwen/qwen3.8-flash"],
  "messages": [ ... ],
  "tools": [ ... ],
  "provider": {
    "sort": { "by": "price", "partition": "none" },
    "require_parameters": true,
    "quantizations": ["fp8", "fp16", "bf16", "unknown"],
    "preferred_min_throughput": { "p90": 50 },
    "preferred_max_latency": { "p90": 3 }
  }
}
```

This is today's `OPENROUTER_CHEAPEST_PROVIDER_ROUTING` with one change: `sort: "price"` becomes
`sort: { by: "price", partition: "none" }`, and `model` becomes `models`. The model ids in the example are
illustrative members of the free-plan catalog.

- **Combines with `provider` and `require_parameters`:** yes. Both live in the same `provider` object, and the
  docs describe `sort`, `partition`, `preferred_*`, `quantizations` and `require_parameters` together.
- **Restriction:** the docs describe `models` as the list OpenRouter tries; when every listed model fails, "OpenRouter
  will return that error". The docs do not add models outside the list. The docs say any error can move the request
  to the next listed model, including context-length validation errors, rate limits, downtime and moderation.
- **Why recommended:** OpenRouter picks by **price** among Naelao's list, which matches §4.1's sort order and keeps
  the choice predictable. Shape B picks by its own quality policy.
- **Not found:** which price `sort.by = "price"` uses when a model has long-context or time-of-day overrides. The
  docs do not say whether the sort sees the override price for this request or the top-level price.
- **Note:** `ai-client.ts` `buildUniversalBody` today sends one `model` and deliberately drops `fallbacks`. WP8 would
  be the first change to send `models`.

### Shape B: the Auto Router with an allowed list

Sources (read 2026-12-11): [Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router.md),
[Model Routing overview](https://openrouter.ai/docs/guides/routing/routers/overview.md),
[Auto Code, "Restrict the models"](https://openrouter.ai/docs/guides/routing/routers/auto-code.md),
[OpenAPI](https://openrouter.ai/openapi.json) (`AutoRouterPlugin`).

```json
{
  "model": "openrouter/auto",
  "messages": [ ... ],
  "plugins": [
    { "id": "auto-router", "allowed_models": ["z-ai/glm-5.3-flash", "deepseek/deepseek-v4.1-flash-1017"], "cost_tier": "low" }
  ],
  "provider": { "sort": "price", "require_parameters": true, "quantizations": ["fp8", "fp16", "bf16", "unknown"] }
}
```

- **Restriction:** "The list is a hard restriction: the router routes only to models it matches." Entries are
  case-sensitive patterns; an id without `*` is an exact match. Up to 1,024 patterns. If nothing is eligible the
  request fails with 404.
- **Combines with `provider`:** yes. "The request goes through the same provider routing a direct request to that
  model would, so provider health, latency, price, and your provider preferences still apply." `provider.max_price`
  "still applies".
- **Chat Completions:** the Auto Code page shows the `plugins` field on a `messages` request, and the OpenAPI
  `ChatRequest` lists `plugins` with `auto-router`.
- **Reasons not to prefer it for workers:**
  1. The router also **picks the reasoning effort** for each request, which would override Naelao's own setting.
  2. It picks with a hidden decision model and policy ("live prices, cache status, and benchmark performance"),
     not with Naelao's cost rules, so §4.1's cost order is only a hint.
  3. Workspace-level saved Auto Router settings can override request settings when "prevent overrides" is on.
  4. Settings sent under the wrong plugin id (`auto-router` vs `auto-beta-router`) are "accepted but silently
     ignored", so a typo removes the restriction without an error.
- **Pricing:** "You pay the standard rate for whichever model is selected. There is no additional fee."

## Q2. Does the response name the served model?

**Answer: yes**, in the body, and again in the generation API. No response header naming the model was found.

- **Body `model`:** the Chat Completions response type has `model: string`; the docs' example says it
  "Could also be ... depending on the 'model' that ends up being used". The fallbacks page says "Requests are
  priced using the model that was ultimately used, which will be returned in the `model` attribute of the
  response body." The Auto Router page says "The `model` field in each response tells you which model answered."
  Sources: [API overview](https://openrouter.ai/docs/api_reference/overview.md),
  [Model Fallbacks](https://openrouter.ai/docs/guides/routing/model-fallbacks.md), read 2026-12-11.
- **Streaming:** the documented response type, shared by `chat.completion` and `chat.completion.chunk`, has `model`; usage
  arrives once in the final chunk.
- **Generation API:** `GET /api/v1/generation?id=<gen id>` returns `model`, `provider_name`, `router`,
  `total_cost`, `native_tokens_prompt`, `native_tokens_cached` and more (OpenAPI `/generation`, read 2026-12-11).
  It needs an API key, so it was not called here.
- **Router detail:** for the Auto Router only, the `X-OpenRouter-Metadata: enabled` request header adds
  `openrouter_metadata` to the response with the candidates and the reason for the pick.
- **Not found:** whether the body's `model` is the plain id (`z-ai/glm-5.3-flash`) or the dated canonical slug
  (`z-ai/glm-5.3-flash-20260826`). Both appear in the catalog. The docs' examples show plain ids. R1's
  comparison should accept either form for a model in the set; one live call can settle it (§7).

## Q3. Which pricing fields does `/models` expose?

Source: `GET https://openrouter.ai/api/v1/models`, 2026-12-11 (473 models), and the
["Pricing Object" section of the Models guide](https://openrouter.ai/docs/guides/overview/models.md), read 2026-12-11.
All prices are **strings**, USD **per token** (not per 1M).

Keys seen in `pricing` across all 473 entries: `prompt`, `completion`, `input_cache_read`, `input_cache_write`,
`input_cache_write_1h`, `input_audio_cache`, `internal_reasoning`, `image`, `image_output`, `audio`,
`audio_output`, `web_search`, `overrides`. The docs also list `request` (fixed cost per call).

| Field | Meaning (docs) | Count | Real example (2026-12-11) |
|---|---|---|---|
| `input_cache_read` | "Cost per cached input token read" | 342 | `z-ai/glm-5.3-flash`: `"prompt": "0.000000105"`, `"input_cache_read": "0.00000002"` |
| `input_cache_write` | "Cost per cached input token write" | 128 | `anthropic/claude-haiku-5.5`: `"input_cache_write": "0.000000125"`, `"input_cache_write_1h": "0.0000002"` |
| `overrides[].min_prompt_tokens` (long-context tier) | "applies when total prompt tokens are strictly greater than this threshold" | 82 models | `anthropic/claude-haiku-5.5`: `{"min_prompt_tokens": 100000, "prompt": "0.0000005", "completion": "0.0000025", "input_cache_read": "0.00000005", ...}` |
| two tiers | same, two entries | e.g. `qwen/qwen3.7-flash` | `[{"min_prompt_tokens": 32000, "prompt": "0.0000001", ...}, {"min_prompt_tokens": 256000, "prompt": "0.0000002", ...}]` |
| `overrides[].utc_start` / `utc_end` / `utc_days` (time of day) | HHMM UTC window, start inclusive, end exclusive, wraps past midnight; `utc_days` limits to weekdays | 1 model at model level; more at endpoint level | `minimax/minimax-m3.1-flash`: `[{"utc_start": 1500, "utc_end": 100, "prompt": "0.000000075", ...}, {"utc_start": 100, "utc_end": 1500, "prompt": "0.00000015", ...}]` |
| plain | `prompt` and `completion` only | — | `z-ai/glm-4.7-flash`: `{"prompt": "0.0000000605", "completion": "0.0000004"}` |

Override rules from the docs, which WP2 must follow:

- An entry applies when **all** of its condition fields match. When several apply, **later entries win per key**.
  Keys absent from an entry inherit the base price.
- The top-level prices are the price "under default conditions", and for time windows "the window that applies
  right now". So a time-of-day model's top-level price depends on **when the catalog was fetched**.
- "Consumers should skip entries containing condition fields they do not recognize rather than apply their prices."
- The most tiers seen on one model is 2 overrides (3 tiers with the base), within WP1's limit of 4.

**Cache writes:** OpenRouter's [Prompt Caching guide](https://openrouter.ai/docs/guides/best-practices/prompt-caching.md)
(read 2026-12-11) says cache-write cost depends on the provider: free for Z.AI ("limited-time free") and DeepSeek,
1.25x input for Anthropic's 5-minute cache and for OpenAI from GPT-5.6, 2x or more for longer TTLs.
`usage.prompt_tokens_details.cache_write_tokens` reports written tokens. §5.2's cost formula has no cache-write
term; for the free-catalog models without `input_cache_write` this is correct, and for the others the
formula **under-counts the first request** after a cache miss. WP1/WP6 should note this or add the term.

## Q4. Allowed models and the free-plan catalog

Source: `GET /api/v1/models` and `GET /api/v1/models/{id}/endpoints` for each model, 2026-12-11 about 11:44 UTC.
USD per 1M tokens. "Model-level" is the `/models` entry. "Routed range" is the min–max over endpoints that
Naelao's routing can reach: quantization `fp8`, `fp16`, `bf16` or `unknown` and `tools` supported.
Economy cap = `isWorkerPriceAllowed` ($0.15 in / $0.60 out). Rows marked **A** are in `ALLOWED_MODELS`;
**F** are in `PLAN_CATALOG_DATA.free`.

| Model | Set | Context (model-level) | Model-level in / out / cache read | Tiers (model-level) | Routed range in / out | Within economy cap at model level? |
|---|---|---|---|---|---|---|
| `z-ai/glm-5.3-flash` | A, F | 1,048,576 | 0.105 / 0.34 / 0.02 | single | 0.0375–0.225 / 0.125–0.75 (22 of 43 endpoints) | yes |
| `deepseek/deepseek-v4.1-flash-1017` | A, F | 1,048,576 | 0.045 / 0.25 / 0.0025 | single (3 routed endpoints have time-of-day prices) | 0.04–0.60 / 0.235–2.40 (50 of 60) | yes |
| `anthropic/claude-haiku-5.5` | A, F | 1,000,000 | 0.10 / 0.50 / 0.01; write 0.125 | **2: above 100,000 prompt tokens 0.50 / 2.50 / 0.05** | same on all 5 endpoints | base yes; **tier 2 no** |
| `anthropic/claude-sonnet-5.5` | A | 1,000,000 | 2.00 / 10.00 / 0.10; write 2.50 | single | 2.00 / 10.00 | no (not a worker model) |
| `anthropic/claude-opus-5.5` | A | 1,000,000 | 4.00 / 20.00 / 0.20; write 5.00 | single | 4.00–8.00 / 20.00–40.00 (a `fast` endpoint at 2x) | no (not a worker model) |
| `meta/muse-ember` | F | 1,048,576 | 0.10 / 0.50 / 0.004; write 0.125 | single | 0.10 / 0.50 | yes |
| `thinkingmachines/inkling-2-small` | F | 1,048,576 | 0.15 / 0.50 / 0.03 | single | 0.15–0.30 / 0.50–1.00 (5 of 11; the 0.075 floor is fp4) | yes, at the limit |
| `inclusionai/ling-3.1-flash` | F | 1,048,576 | **0.30 / 0.90** / 0.06 | single | 0.30 / 0.90 (1 endpoint) | **no** (snapshot said 0.075 / 0.225) |
| `minimax/minimax-m3.1-flash` | F | 1,048,576 | 0.15 / 0.60 / 0.015 at 11:44 UTC | **time of day:** 0.075 / 0.30 from 15:00 to 01:00 UTC | 0.131–0.15 / 0.525–0.60 (7 of 12) | yes, at the limit |
| `qwen/qwen3.8-flash` | F | 1,000,000 | 0.113 / 0.382 / 0.014; write 0.177 | single | 0.113–0.15 / 0.382–0.47 (2 of 3) | yes |
| `openai/gpt-6-luna` | F | 1,050,000 | 0.10 / 0.50 / 0.01; write 0.125 | **2: above 272,000 prompt tokens 0.20 / 0.75 / 0.02** | 0.05–0.20 / 0.25–1.00 | base yes; **tier 2 no** |
| `xiaomi/mimo-v2.6-flash` | F | 1,048,576 | 0.14 / 0.28 / 0.0028 | single | 0.14–0.30 / 0.27–0.80 | yes |

Findings:

1. **The model-level price is not what Naelao pays.** It matches one endpoint, not the routed cheapest. For GLM the
   model-level 0.105 is an nvfp4 endpoint that Naelao's routing excludes; the cheapest routed endpoint is 0.0375
   and the most expensive is 0.225. A worst-case reservation (§4.3 R2) built from the model-level price can be
   **too low by about 2x** for GLM and up to **13x** for DeepSeek if the request lands on an expensive endpoint
   (fallbacks and the latency/throughput preferences can move it there). WP2 should either take the price from
   `/endpoints` filtered by Naelao's quantizations, or send `provider.max_price` with the worst-case price it reserved.
2. **Plan catalog floors include 4-bit endpoints.** The 2026-11-30 snapshot's floors for DeepSeek (0.04, fp4),
   Inkling (0.075, fp4 flex) and others come from endpoints Naelao's routing never uses. The spec already says
   the eligible set must use fresh evidence; this confirms it.
3. **Ling 3.1 Flash is above the economy cap today** (0.30 / 0.90). §4.1 check 9 would exclude it.
4. **Two pool models have long-context tiers that break the cap**: Haiku 5.5 above 100,000 prompt tokens and
   GPT-6 Luna above 272,000. With `MAX_REASONER_INPUT_TOKENS = 32,000` neither tier is reachable today.
5. **One pool model has time-of-day prices** (MiniMax M3.1 Flash, half price 15:00–01:00 UTC), and three routed
   DeepSeek endpoints have weekday peak windows.
6. **Ruling:** the economy cap was compared with model-level prices, because that is what
   `isWorkerPriceAllowed` receives today — cost if wrong: findings 3 and 4 change if the caller passes endpoint
   prices instead.

## Q5. Is GLM's context window 1,048,576?

**Yes.** `/models` gives `context_length: 1048576` and `top_provider.context_length: 1048576`,
`max_completion_tokens: 131072` (2026-12-11). This equals `MODEL_CONTEXT_WINDOWS["openrouter/z-ai/glm-5.3-flash"]`.
Routed endpoints report 1,048,576 or 1,048,575 (Together). Two 4-bit endpoints that Naelao's routing excludes report
32,768 and 393,216.

The other allowed models also match `MODEL_CONTEXT_WINDOWS` today: DeepSeek V4.1 Flash 1017 is 1,048,576 in the
catalog and 1,000,000 in `models.ts` (the repo value is the smaller, so it is safe); Haiku, Sonnet and Opus 5.5 are
1,000,000 in both. Some routed DeepSeek endpoints are smaller (262,144 at Featherless; 1,000,000–1,040,000 at
others); `require_parameters` does not filter by context length, so the window check (§4.1 check 6) should use the
smallest routed endpoint when the request is large.

## 5. What this changes for later packages

These are recommendations for the packages that own the files. WP0 changes no code.

| Package | Change suggested by this evidence |
|---|---|
| WP1 (`context-price.ts`, open as PR 93) | No change needed for token tiers. Time-of-day prices do not fit `PriceSchedule`: either WP2 resolves the schedule **at request time** for the current UTC instant, or a later change adds a time condition. Consider a cache-write price (Q3). |
| WP2 (catalog parser) | Parse `input_cache_read` and `overrides[]`. Map `min_prompt_tokens: N` to `fromInputTokens: N + 1`. Apply "later entries win per key" and "absent keys inherit". Skip entries with unknown condition fields. For time windows, resolve for the request instant and label the schedule `catalog` with the fetch time. Prefer endpoint prices over the model-level price for worst-case cost (Q4, finding 1). |
| WP4 (eligible set) | Check 9 (economy cap) would exclude Ling 3.1 Flash today and the upper tiers of Haiku 5.5 and GPT-6 Luna. |
| WP8 (selection body) | **Build it** with Shape A. Keep R1 even though the docs promise the restriction: the served-model check is the only enforcement Naelao controls. Accept the plain id or the canonical slug of a set member. |
| Reservations (R2) | Use the highest routed endpoint price, or send `provider.max_price` at the reserved worst case. |

## 6. Fixture

`workers/agents/src/shared/__fixtures__/openrouter-models-pricing.json` holds five real `/models` entries from
2026-12-11, trimmed to `id`, `canonical_slug`, `name`, `context_length`, architecture modalities, `pricing` (verbatim),
`top_provider` and `supported_parameters`, under `data` like the real response. A `_source` key records the URL,
time, and which case each entry covers:

| Entry | Case |
|---|---|
| `z-ai/glm-5.3-flash` | single tier with cache read |
| `anthropic/claude-haiku-5.5` | one long-context tier, cache read and cache write |
| `qwen/qwen3.7-flash` | two long-context tiers |
| `minimax/minimax-m3.1-flash` | time-of-day overrides, no token tier |
| `z-ai/glm-4.7-flash` | plain: prompt and completion only |

## 7. Still open (needs one live call, not done here)

These can only be confirmed with an API key and a paid request, which WP0 does not allow. They fit inside WP9
Phase 2's approved allocation, or a separately approved single test-model call.

1. With Shape A, the served `model` is always one of the listed ids (R1 is the guard either way).
2. The exact form of the served `model` (plain id or dated canonical slug).
3. Which price `sort: { by: "price", partition: "none" }` ranks by when a listed model has overrides.

## Sources

All read on 2026-12-11.

- `GET https://openrouter.ai/api/v1/models` (public, no key; 473 models)
- `GET https://openrouter.ai/api/v1/models/{id}/endpoints` for the 12 models in Q4 (public, no key)
- [Model Fallbacks](https://openrouter.ai/docs/guides/routing/model-fallbacks.md)
- [Provider Routing](https://openrouter.ai/docs/guides/routing/provider-selection.md), sections "Advanced Sorting with Partition" and "Requiring Providers to Support All Parameters"
- [Auto Router](https://openrouter.ai/docs/guides/routing/routers/auto-router.md)
- [Model Routing overview](https://openrouter.ai/docs/guides/routing/routers/overview.md)
- [Auto Code](https://openrouter.ai/docs/guides/routing/routers/auto-code.md)
- [Models guide, "Pricing Object" and "Pricing Overrides"](https://openrouter.ai/docs/guides/overview/models.md)
- [API overview, response schema and "Querying cost and stats"](https://openrouter.ai/docs/api_reference/overview.md)
- [Prompt Caching](https://openrouter.ai/docs/guides/best-practices/prompt-caching.md)
- [OpenAPI specification](https://openrouter.ai/openapi.json) (`ChatRequest`, `AutoRouterPlugin`, `ProviderSortConfig`, `/generation`)
- Repo: `packages/billing-core/src/{models.ts,openrouter-plan-catalog.ts,openrouter-plan-catalog.data.ts}`,
  `workers/agents/src/shared/{ai-client.ts,openrouter-model-catalog.ts}`,
  `workers/agents/src/script-engine/worker-model-routing.ts`
