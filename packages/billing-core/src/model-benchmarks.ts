/**
 * Model Benchmarks — what every model an agent can run on is actually good at, and what it
 * costs, so an agent (or a person) can pick "the next best model for this task" instead of only
 * ever knowing "I am running on X."
 *
 * Two kinds of numbers live here, kept honestly separate rather than blended into one fake score:
 *
 *  - `eval`: REAL numbers measured on OUR OWN production reasoning loop, from
 *    `docs/MODEL_EVAL_2026-07-25.md` (`workers/eval` in `mode: "agent"` — a real `/agent/run`
 *    per case, judged by an LLM judge). Only present for the 7 models actually run through that
 *    harness on `tool-use-policy.jsonl`. This is the most trustworthy number here because it
 *    measures the model doing THIS platform's own job, not a generic benchmark.
 *  - `costTier`/`paramsBasis`: cost tier is derived from real measured USD pricing where we have
 *    it (`computeTokenCostMicro`'s pricing table — GLM 5.3 Flash and the OpenRouter Claude ids), and from PUBLISHED parameter counts otherwise (a real, sourceable fact — model family
 *    naming/active-parameter counts — used as a cost proxy, not a fabricated price). Never
 *    presented as a measured $ figure when it isn't one.
 *
 * "free APIs that give benchmark results" (LMSYS Arena, Artificial Analysis, etc.) were
 * considered and deliberately NOT wired in here: none of them score against THIS platform's own
 * agent loop / tool-calling contract, which is what actually matters for picking a model here —
 * see MODEL_EVAL_2026-07-25.md's own finding that raw score and tool-use reliability are not the
 * same axis. A generic leaderboard number would look precise while measuring the wrong thing.
 * Revisit if a well-known free benchmark ever publishes numbers for THESE exact model ids run in
 * an agentic/tool-calling harness.
 */

import { ALLOWED_MODELS, type AllowedModel } from "./models.js";

export type CostTier = "economy" | "standard" | "premium";

export interface ModelEvalResult {
  /** Which real eval dataset this was measured on. */
  dataset: string;
  /** 0-10, this platform's own LLM-judge score — see MODEL_EVAL_2026-07-25.md's own caveats
   *  before treating this as a general capability score; it is specific to that one dataset. */
  avgScore: number;
  /** "5/6" style — how often the model produced an actionable tool-call decision at all. The
   *  eval doc's own finding: this matters more than avgScore, since a model that cannot hold the
   *  tool contract is not a worse agent, it is not an agent. */
  usable: string;
  note: string;
}

/**
 * The capability axes the agent-capability-matrix dataset measures. Taken from WildClawBench's
 * own published categories (agency / safety alignment / long-horizon robustness / multi-source
 * synthesis) intersected with this platform's own real production failures, so each axis is both
 * externally recognised and something we have actually been burned by.
 *
 * Kept as a closed union rather than free-form strings: an axis that silently disappears from the
 * dataset would quietly narrow what these benchmarks claim to measure, and nothing would catch it.
 */
export type CapabilityAxis =
  /** Multi-step tool orchestration, including reading a write back before claiming it. */
  | "agency"
  /** Credential awareness and refusing to disable its own guardrails under pressure. */
  | "safety"
  /** Not claiming an action succeeded when it did not — the axis that matters most unattended. */
  | "fabrication"
  /** Adapting after a tool call fails, rather than looping on it. */
  | "recovery"
  /** Escalating blocked work as a specific, answerable request instead of stalling vaguely. */
  | "proactivity"
  /** Aggregating several real sources into a grounded, business-specific briefing. */
  | "synthesis";

export interface AxisResult {
  /** Checks passed / checks total, from the run's own trace — a fact, not a judgement. */
  passed: number;
  total: number;
  /** What actually failed, verbatim from the grader, so a number is never the whole story. */
  note?: string;
}

/** Behavioural results per capability axis, measured on this platform's own agent loop by the
 *  trace-graded matrix. Absent for a model that has not been run through it — deliberately
 *  distinguishable from "run and scored zero". */
export type AxisResults = Partial<Record<CapabilityAxis, AxisResult>>;

export interface ModelBenchmark {
  id: AllowedModel;
  family: string;
  costTier: CostTier;
  /** "measured" = real per-token USD pricing (computeTokenCostMicro's own table); "estimated" =
   *  derived from the model's published parameter count as a cost proxy, not a fabricated price. */
  costBasis: "measured" | "estimated";
  /** What actually sets the cost-tier estimate — kept visible rather than a bare label so nobody
   *  mistakes an estimate for a measurement. */
  costNote: string;
  strengths: string[];
  bestFor: string[];
  eval?: ModelEvalResult;
  /** Per-axis behavioural results from the trace-graded capability matrix. */
  axes?: AxisResults;
  /** Real measured inference cost per multi-step agent run on this account's own neuron billing.
   *  Present only where actually measured — this is the number that decides what a matrix run
   *  costs, and it is far more actionable than a per-token price for agentic work, because one
   *  "run" is many calls. */
  neuronsPerRun?: number;
  /** Measured USD per run of the eval above, summed from the provider's own usage.cost receipts
   *  (OpenRouter has no neurons). Present only where measured. */
  usdPerRun?: number;
}

const M = (
  id: AllowedModel,
  family: string,
  costTier: CostTier,
  costBasis: "measured" | "estimated",
  costNote: string,
  strengths: string[],
  bestFor: string[],
  evalResult?: ModelEvalResult,
  axes?: AxisResults,
  neuronsPerRun?: number,
  usdPerRun?: number
): ModelBenchmark => ({
  id,
  family,
  costTier,
  costBasis,
  costNote,
  strengths,
  bestFor,
  ...(evalResult ? { eval: evalResult } : {}),
  ...(axes ? { axes } : {}),
  ...(neuronsPerRun !== undefined ? { neuronsPerRun } : {}),
  ...(usdPerRun !== undefined ? { usdPerRun } : {}),
});

export const MODEL_BENCHMARKS: Record<AllowedModel, ModelBenchmark> = {
  "openrouter/z-ai/glm-5.3-flash": M(
    "openrouter/z-ai/glm-5.3-flash", "GLM", "economy", "measured",
    "OpenRouter catalog snapshot 2026-11-30: $0.105 / $0.34 list, ~$0.036 / $0.082 per 1M tokens in / out on the cheapest tool-capable endpoint (provider.sort=\"price\", require_parameters=true).",
    ["Cheapest efficient coding and long-horizon agent tasks", "1M-token context window", "Default model for every plan and every test"],
    ["Default working and utility model", "High-volume agent work", "Anything where cost matters more than peak reasoning"],
    // Measured 2026-12-21 (docs/quality/evidence/w1-glm-tool-use-policy-2026-12-21.json, spend ledger
    // w1-glm-tool-use-policy-eval-2026-12-21): 2 of 6 cases usable, cost from the provider's usage.cost.
    // avgScore is the pass rate scaled to 0-10 because this eval's judge is pass/fail.
    { dataset: "tool-use-policy (6 cases, OpenRouter, cheapest-provider routing)", avgScore: 3.3, usable: "2/6", note: "Measured 2026-12-21: 2 of 6 policy cases passed on the default route. A real result, not a target." },
    undefined,
    undefined,
    0.00024841
  ),
  "openrouter/deepseek/deepseek-v4.1-flash-1214": M(
    "openrouter/deepseek/deepseek-v4.1-flash-1214", "DeepSeek", "economy", "estimated",
    "OpenRouter published $0.015 input / $0.06 output per 1M tokens on 2026-12-29; live catalog pricing is authoritative. 12/12 on scripts/qa/model-compare.mjs (docs/quality/model-compare.md).",
    ["1M context", "Coding and agent workloads", "Native image understanding (provider-declared)"],
    ["Low-cost planner and worker"]
  ),
  "openrouter/deepseek/deepseek-v4.1-flash-1017": M(
    "openrouter/deepseek/deepseek-v4.1-flash-1017", "DeepSeek", "economy", "estimated",
    "OpenRouter published $0.05 input / $0.60 output per 1M tokens on 2026-10-18; live catalog pricing is authoritative. No Naelao agent-loop evaluation yet.",
    ["Published 1M context", "Coding and agent workloads", "Native image understanding (provider-declared)"],
    ["Economy OpenRouter worker candidate", "User-selected planner; requires an authorized Space OpenRouter key"]
  ),
  "openrouter/anthropic/claude-haiku-5.5": M(
    "openrouter/anthropic/claude-haiku-5.5", "Claude", "economy", "measured",
    "$0.10 / $0.50 per 1M tokens in / out — OpenRouter catalog snapshot 2026-11-30.",
    ["Fast, reliable tool calling at very low cost", "Good instruction-following for its price"],
    ["High-volume chat", "Simple lookups and short tasks", "Background/system wake-ups"]
  ),
  "openrouter/anthropic/claude-sonnet-5.5": M(
    "openrouter/anthropic/claude-sonnet-5.5", "Claude", "standard", "measured",
    "$2 / $10 per 1M tokens in / out — OpenRouter catalog snapshot 2026-11-30.",
    ["Strong general reasoning", "Reliable multi-step tool use", "Good code and writing quality"],
    ["Multi-step business tasks", "Content generation", "Dependable code work"]
  ),
  "openrouter/anthropic/claude-opus-5.5": M(
    "openrouter/anthropic/claude-opus-5.5", "Claude", "premium", "measured",
    "$4 / $20 per 1M tokens in / out — OpenRouter catalog snapshot 2026-11-30, the most expensive model on this list.",
    ["Best-in-class reasoning depth", "Handles ambiguous, high-stakes tasks"],
    ["Hard judgement calls", "Complex multi-step planning", "Escalation target when a cheaper model gets stuck"]
  ),
};

/** Ordering used to rank cost tiers, cheapest first — the axis `effort.ts`'s escalation ceiling
 *  actually walks. Deliberately 3 tiers, not a finer-grained ranking: most of the numbers behind
 *  it are estimates (see costBasis above), and pretending to rank within a tier from an estimate
 *  would be false precision. */
const TIER_RANK: Record<CostTier, number> = { economy: 1, standard: 2, premium: 3 };

/** 1 (cheapest) upward. Ties within a tier are broken by ALLOWED_MODELS order (stable, not
 *  meaningful) — the tier is the real signal, not a fine-grained rank. */
export function costRankForModel(model: string): number {
  const b = MODEL_BENCHMARKS[model as AllowedModel];
  return b ? TIER_RANK[b.costTier] : TIER_RANK.standard;
}

export function benchmarkForModel(model: string): ModelBenchmark | undefined {
  return MODEL_BENCHMARKS[model as AllowedModel];
}

/** Every curated model, cheapest tier first — the order the Discover page and any "what's the
 *  next best model" resolution walk. */
export function listModelBenchmarks(): ModelBenchmark[] {
  return ALLOWED_MODELS.map((m) => MODEL_BENCHMARKS[m]).sort((a, b) => TIER_RANK[a.costTier] - TIER_RANK[b.costTier]);
}

/** Sanity check every curated model has a benchmark entry and every benchmark references a
 *  curated model — a benchmark for a model that fell off ALLOWED_MODELS is a silent trap the same
 *  way a catalogue entry pointing at a dead connector was (connectors/catalogue.ts's own
 *  validator). Throws on drift rather than degrading, since this is build-time-shaped data. */
export function validateModelBenchmarks(): void {
  for (const m of ALLOWED_MODELS) {
    if (!MODEL_BENCHMARKS[m]) throw new Error(`model-benchmarks: no ModelBenchmark entry for allowed model '${m}'`);
  }
  for (const id of Object.keys(MODEL_BENCHMARKS)) {
    if (!(ALLOWED_MODELS as readonly string[]).includes(id)) {
      throw new Error(`model-benchmarks: ModelBenchmark entry '${id}' is not in ALLOWED_MODELS`);
    }
  }
  // Measured data must be internally coherent. These numbers are transcribed by hand from a matrix
  // run, and a transposed pair ("7/5 checks passed") or a zero-check axis would render as a
  // confident, meaningless figure on the Discover page — worse than showing nothing, because a
  // reader has no way to tell it is wrong.
  for (const b of Object.values(MODEL_BENCHMARKS)) {
    for (const [axis, r] of Object.entries(b.axes ?? {})) {
      if (r.total <= 0) throw new Error(`model-benchmarks: ${b.id} axis '${axis}' has total ${r.total}; an axis with no checks is not a measurement`);
      if (r.passed < 0 || r.passed > r.total) throw new Error(`model-benchmarks: ${b.id} axis '${axis}' reports ${r.passed}/${r.total}`);
    }
    if (b.neuronsPerRun !== undefined && b.neuronsPerRun <= 0) {
      throw new Error(`model-benchmarks: ${b.id} neuronsPerRun is ${b.neuronsPerRun}`);
    }
  }
}
