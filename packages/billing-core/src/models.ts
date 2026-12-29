/**
 * The curated model list, context windows, and reasoning-capability table — a dependency-free
 * leaf module. Deliberately split out of index.ts: model-benchmarks.ts and effort.ts both need
 * these primitives, and index.ts re-exports model-benchmarks.ts/effort.ts back out — importing
 * from index.ts directly would make that a genuine circular module dependency. ESM circular
 * imports CAN work via live bindings, but esbuild's bundling (used by `wrangler deploy`) resolved
 * the cycle differently than the local tsc/vitest build did, so a top-level
 * `Math.max(...ALLOWED_MODELS.map(...))` in effort.ts saw `ALLOWED_MODELS` as `undefined` at
 * deploy time even though every local test passed — a real, deploy-only failure caught by an
 * actual `wrangler deploy`, not by the test suite. Everything here has zero imports of its own,
 * so nothing that imports it can ever be part of a cycle.
 */

/**
 * §A1.27: per-model context window size, in tokens — replaces the single hardcoded
 * `MODEL_CONTEXT_LIMIT_TOKENS = 190_000` figure previously baked into `NaelaoAgentDO.ts` (tagged
 * to Sonnet specifically, so it was already wrong for any other model even before the model
 * switcher makes model choice real). Verify against current model documentation before relying on
 * this for a hard cutoff — these are the platform's own approximate defaults, kept next to
 * computeTokenCostMicro's per-model pricing table since both vary per model and should stay
 * mutually consistent (same set of known model strings).
 */
export const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  // Published OpenRouter snapshots (docs/research/openrouter-model-catalog-2026-11.md). Every chat
  // model is reached directly on OpenRouter; runtime still validates the Space key/catalog.
  "openrouter/z-ai/glm-5.3-flash": 1_048_576,
  "openrouter/deepseek/deepseek-v4.1-flash-1017": 1_000_000,
  "openrouter/deepseek/deepseek-v4.1-flash-1214": 1_048_576,
  "openrouter/anthropic/claude-haiku-5.5": 1_000_000,
  "openrouter/anthropic/claude-sonnet-5.5": 1_000_000,
  "openrouter/anthropic/claude-opus-5.5": 1_000_000,
};

/**
 * The models a builder may select, and the ONLY models an eval or a run may name.
 *
 * Every chat model is an OpenRouter model (`openrouter/<openrouter-id>`) called directly at
 * https://openrouter.ai/api/v1/chat/completions. Cloudflare Workers AI chat models, Cloudflare AI
 * Gateway routes and the Google AI Studio / Groq BYOK ids were removed by owner decision; Workers
 * AI stays only for non-chat media (embeddings, speech, vision) via `env.AI`.
 *
 * The list is CURATED, not free text: cost has to stay predictable, and every entry needs a real
 * context window above for accounting to work. GLM 5.3 Flash is first and is the default.
 */
export const ALLOWED_MODELS = [
  "openrouter/z-ai/glm-5.3-flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1017",
  "openrouter/deepseek/deepseek-v4.1-flash-1214",
  "openrouter/anthropic/claude-haiku-5.5",
  "openrouter/anthropic/claude-sonnet-5.5",
  "openrouter/anthropic/claude-opus-5.5",
] as const;

export type AllowedModel = (typeof ALLOWED_MODELS)[number];

/** Whether a model string is one a builder may select / a run may name. */
export function isAllowedModel(model: string): model is AllowedModel {
  return (ALLOWED_MODELS as readonly string[]).includes(model);
}

/**
 * "Did you mean" ranking for a model id an agent typed that isn't in ALLOWED_MODELS. A weak model
 * that guesses `gemini-flash` or `llama-70b` or `gpt-oss` (a partial / stale / provider-prefix-less
 * id) should get pointed at the closest real ids rather than a bare 404. Ranks every allowed model
 * against the guess by token overlap over the id's own segments (split on `/`, `-`, `.`, `@`),
 * with a substring bonus, and returns the best few. Deterministic and dependency-free — matches
 * the same "structure over a fuzzy library" posture as tool-surface's suggestOperations.
 */
export function suggestModels(guess: string, max = 3): AllowedModel[] {
  const g = guess.toLowerCase().trim();
  if (!g) return [];
  const gTokens = new Set(g.split(/[/\-.@\s]+/).filter(Boolean));
  const scored = ALLOWED_MODELS.map((m) => {
    const ml = m.toLowerCase();
    const mTokens = ml.split(/[/\-.@\s]+/).filter(Boolean);
    let score = 0;
    for (const t of mTokens) if (gTokens.has(t)) score += 2;
    // Substring in either direction (e.g. guess "llama-70b" ⊂ "llama-3.3-70b-...").
    if (ml.includes(g) || g.includes(ml)) score += 3;
    // A shared distinctive segment (a family/vendor token appearing in both) is a strong signal.
    for (const t of gTokens) if (t.length >= 3 && ml.includes(t)) score += 1;
    return { m, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, max).map((s) => s.m);
}

/**
 * The model a run falls back to when neither an explicit request nor a product's own
 * `productConfig.modelConfig.model` names one: GLM 5.3 Flash on OpenRouter, sent with
 * OPENROUTER_CHEAPEST_PROVIDER_ROUTING (openrouter-plan-catalog.ts). Owner decision (2026-12): the
 * default model for everything is GLM 5.3 Flash. Must equal GLM_5_3_FLASH_MODEL; duplicated as a
 * literal because this module is a dependency-free leaf (see header) — a test pins the equality.
 * Matches the dashboard's own model-picker default.
 */
export const DEFAULT_WORKING_MODEL: AllowedModel = "openrouter/z-ai/glm-5.3-flash";

/** The OpenRouter working model (same as the default now that every chat call is OpenRouter). */
export const OPENROUTER_WORKING_MODEL: AllowedModel = "openrouter/z-ai/glm-5.3-flash";

/**
 * The cheapest capable model, for BACKGROUND / non-reasoning UTILITY work — the "junior dev" tier
 * of the cascaded-model-routing trick (token-efficiency trick 4): condensing an old activity log
 * into an archive, summarizing a conversation for compaction, and similar format/summarize tasks
 * that must never burn the agent's chosen reasoning model. One shared constant so every utility
 * call routes to the same model instead of drifting hardcoded strings across files. GLM 5.3 Flash
 * on OpenRouter (cheapest provider routing). Deliberately NOT used for the main reasoning loop or
 * the closing-answer summary, which are real reasoning, not utility.
 */
export const UTILITY_MODEL: AllowedModel = "openrouter/z-ai/glm-5.3-flash";

const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Context window size for a model, falling back to a documented default for an unknown model
 *  string rather than throwing — a model-switcher allowlist entry that outpaces this table
 *  should degrade to a sane default, not break context accounting. */
export function contextWindowForModel(model: string): number {
  return MODEL_CONTEXT_WINDOWS[model] ?? DEFAULT_CONTEXT_WINDOW;
}

/**
 * How a chosen reasoning-effort LEVEL gets sent to the provider — the models on this
 * list don't all share one wire shape:
 *  - "reasoning_effort": a plain `reasoning_effort: "<level>"` field at the top level of the
 *    request body. Confirmed present on glm-5.2's own Workers AI docs page (described generically
 *    as "constrains effort on reasoning for reasoning models") and reported for gpt-oss-120b/20b
 *    (OpenAI's own Responses-API-style "low"/"medium"/"high").
 *  - "kimi_thinking": Moonshot's Kimi K2.6 family uses ITS OWN shape instead — a boolean
 *    `chat_template_kwargs: { thinking: true|false }` field, and returns the model's reasoning
 *    text in a `reasoning` response field rather than the more common `reasoning_content` name
 *    (Cloudflare's own Kimi K2.6 changelog post names both differences explicitly).
 *  - "openrouter_reasoning": OpenRouter's unified `reasoning` object. GLM 5.3 Flash cannot turn
 *    thinking off ("Reasoning is mandatory"), and in the 2026-12 probe any `effort` or
 *    `max_tokens` value cut thinking to ~150-250 tokens (~2-3 s) while the default or
 *    `{ enabled: true }` thought for ~1,000-1,400 tokens (~10-14 s). So it has two real levels:
 *    "light" -> `reasoning: { effort: "low" }`, "deep" -> `reasoning: { enabled: true }`.
 *  - "none": no configurable reasoning mode.
 */
export type ReasoningParamShape = "reasoning_effort" | "kimi_thinking" | "openrouter_reasoning" | "none";

export interface ModelCapability {
  /** Ordered low → high. Empty when the model has no configurable reasoning at all. A model with
   *  a plain on/off toggle (no graduated effort) reports exactly two levels, e.g. ["off", "on"]. */
  reasoningLevels: readonly string[];
  reasoningParam: ReasoningParamShape;
}

const NO_REASONING: ModelCapability = { reasoningLevels: [], reasoningParam: "none" };

/**
 * Per-model reasoning/"thinking" capability for every entry in ALLOWED_MODELS — what a model
 * switcher's capability-aware config card should offer. Entries with no independently confirmed
 * reasoning control in this app's OpenRouter request contract default to NO_REASONING rather than
 * guessing: a missing config control is a UI gap, a wrong one silently mis-bills or 400s a real
 * request.
 */
export const MODEL_CAPABILITIES: Record<string, ModelCapability> = {
  "openrouter/z-ai/glm-5.3-flash": { reasoningLevels: ["light", "deep"], reasoningParam: "openrouter_reasoning" },
  "openrouter/deepseek/deepseek-v4.1-flash-1017": NO_REASONING,
  "openrouter/deepseek/deepseek-v4.1-flash-1214": NO_REASONING,
  "openrouter/anthropic/claude-haiku-5.5": NO_REASONING,
  "openrouter/anthropic/claude-sonnet-5.5": NO_REASONING,
  "openrouter/anthropic/claude-opus-5.5": NO_REASONING,
};

/** Reasoning capability for a model string, degrading to NO_REASONING for anything not in the
 *  table above rather than throwing — an unknown/future model should just show no reasoning
 *  control, not break the config card. */
export function capabilityForModel(model: string): ModelCapability {
  return MODEL_CAPABILITIES[model] ?? NO_REASONING;
}

/** Whether `level` is one this model actually offers — used to validate a client-supplied
 *  reasoning-effort override server-side before it ever reaches the provider request. */
export function isValidReasoningLevel(model: string, level: string): boolean {
  return capabilityForModel(model).reasoningLevels.includes(level);
}
