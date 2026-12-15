/**
 * Context cliff decision (spec section 6, WP6). Pure: no I/O, no judge.
 *
 * Compares keep, compact and (in openrouter_select mode only) switch options over the remaining
 * steps, using the input-tiered price schedules from billing-core, and picks the cheapest feasible one.
 */
import { nextCliff, requestCostMicroUsd, type PriceSchedule } from "@naelao/billing-core";

export interface ModelOption {
  model: string;
  schedule: PriceSchedule;
  windowTokens: number;
}

export interface CliffInput {
  mode: "manual" | "openrouter_select";
  current: ModelOption;
  eligible: ModelOption[]; // excludes current
  contextTokens: number; // projected input of the next request
  cachedFraction: number; // 0..1
  growthPerStepTokens: number;
  outputPerStepTokens: number;
  remainingSteps: { estimate: number; confident: boolean };
  compaction: { summaryCallMicroUsd: number; compactedTokens: number; redoSteps: number };
  limits: { remainingBudgetMicroUsd: number; perCallMaxInputTokens: number };
  margin?: number; // default 0.15
}

export interface CliffOption {
  action: "keep" | "compact" | "switch";
  model: string;
  totalMicroUsd: number;
  feasible: boolean;
  reason?: string;
}

export interface CliffDecision {
  chosen: CliffOption;
  options: CliffOption[];
  clarity: "clear" | "unclear";
  reasons: string[];
}

const DEFAULT_MARGIN = 0.15;

const invalid = (field: string): Error => new Error(`invalid_cliff_input:${field}`);

function requireNonNegative(name: string, n: number): void {
  if (!Number.isFinite(n) || n < 0) throw invalid(name);
}

function validateInput(input: CliffInput): void {
  requireNonNegative("contextTokens", input.contextTokens);
  if (!Number.isFinite(input.cachedFraction) || input.cachedFraction < 0 || input.cachedFraction > 1) {
    throw invalid("cachedFraction");
  }
  requireNonNegative("growthPerStepTokens", input.growthPerStepTokens);
  requireNonNegative("outputPerStepTokens", input.outputPerStepTokens);
  requireNonNegative("remainingSteps.estimate", input.remainingSteps.estimate);
  requireNonNegative("compaction.summaryCallMicroUsd", input.compaction.summaryCallMicroUsd);
  requireNonNegative("compaction.compactedTokens", input.compaction.compactedTokens);
  requireNonNegative("compaction.redoSteps", input.compaction.redoSteps);
  requireNonNegative("limits.remainingBudgetMicroUsd", input.limits.remainingBudgetMicroUsd);
  requireNonNegative("limits.perCallMaxInputTokens", input.limits.perCallMaxInputTokens);
  requireNonNegative("current.windowTokens", input.current.windowTokens);
  input.eligible.forEach((m, i) => requireNonNegative(`eligible[${i}].windowTokens`, m.windowTokens));
  if (input.margin !== undefined) requireNonNegative("margin", input.margin);
}

interface SequenceResult {
  totalMicroUsd: number;
  maxInputTokens: number;
}

/**
 * Sums the cost of `steps` consecutive requests. Step i (1-based) has input start + (i-1) * growth.
 * The cache rate is `cachedFraction` for every step, except that the first step is uncached when
 * `firstStepCold` is set (a new prefix, or a model with no cache).
 */
function sequenceCost(
  schedule: PriceSchedule,
  start: number,
  growth: number,
  steps: number,
  output: number,
  cachedFraction: number,
  firstStepCold: boolean,
): SequenceResult {
  let totalMicroUsd = 0;
  let maxInputTokens = start;
  for (let i = 0; i < steps; i++) {
    const inputTokens = start + i * growth;
    const fraction = i === 0 && firstStepCold ? 0 : cachedFraction;
    const cachedInputTokens = Math.floor(fraction * inputTokens);
    totalMicroUsd += requestCostMicroUsd(schedule, { inputTokens, cachedInputTokens, outputTokens: output });
    maxInputTokens = Math.max(maxInputTokens, inputTokens);
  }
  return { totalMicroUsd, maxInputTokens };
}

function buildOption(
  action: CliffOption["action"],
  model: string,
  totalMicroUsd: number,
  maxInputTokens: number,
  window: number,
  input: CliffInput,
): CliffOption {
  let reason: string | undefined;
  if (maxInputTokens > window) reason = "exceeds_window";
  else if (maxInputTokens > input.limits.perCallMaxInputTokens) reason = "exceeds_per_call_limit";
  else if (totalMicroUsd > input.limits.remainingBudgetMicroUsd) reason = "over_budget";
  return reason === undefined
    ? { action, model, totalMicroUsd, feasible: true }
    : { action, model, totalMicroUsd, feasible: false, reason };
}

/** Chooses keep, compact or switch for the next request using the spec's deterministic option costs. */
export function decideContextAction(input: CliffInput): CliffDecision {
  validateInput(input);
  const margin = input.margin ?? DEFAULT_MARGIN;
  const steps = Math.max(1, Math.round(input.remainingSteps.estimate));
  const output = input.outputPerStepTokens;
  const growth = input.growthPerStepTokens;
  const { compaction } = input;

  // keep: current model, current context, cache applies to every step.
  const keepSeq = sequenceCost(input.current.schedule, input.contextTokens, growth, steps, output, input.cachedFraction, false);
  const keep = buildOption("keep", input.current.model, keepSeq.totalMicroUsd, keepSeq.maxInputTokens, input.current.windowTokens, input);

  // compact: summary call, plus one redo step, plus the remaining steps on the compacted context.
  // Ruling: the spec does not define avgStepCost. A redone step is priced as one uncached step at the
  // compacted size on the current model, which keeps the redo cost deterministic and easy to check.
  const avgStepCost = requestCostMicroUsd(input.current.schedule, {
    inputTokens: compaction.compactedTokens,
    cachedInputTokens: 0,
    outputTokens: output,
  });
  const compactSeq = sequenceCost(
    input.current.schedule,
    compaction.compactedTokens,
    growth,
    steps,
    output,
    input.cachedFraction,
    true,
  );
  const compactTotal = compaction.summaryCallMicroUsd + compaction.redoSteps * avgStepCost + compactSeq.totalMicroUsd;
  const compact = buildOption("compact", input.current.model, compactTotal, compactSeq.maxInputTokens, input.current.windowTokens, input);

  const options: CliffOption[] = [keep, compact];

  // switch: only in openrouter_select mode. A new model has no cache, so the first step is cold.
  if (input.mode === "openrouter_select") {
    for (const m of input.eligible) {
      const seq = sequenceCost(m.schedule, input.contextTokens, growth, steps, output, input.cachedFraction, true);
      options.push(buildOption("switch", m.model, seq.totalMicroUsd, seq.maxInputTokens, m.windowTokens, input));
    }
  }

  // Feasible options in candidate order (keep, compact, switches); the stable sort keeps that order on ties.
  const feasible = options.filter((o) => o.feasible).sort((a, b) => a.totalMicroUsd - b.totalMicroUsd);
  const winner = feasible[0];
  const runnerUp = feasible[1];

  let chosen: CliffOption;
  if (winner === undefined) {
    chosen = {
      action: compact.action,
      model: compact.model,
      totalMicroUsd: compact.totalMicroUsd,
      feasible: false,
      reason: "no_feasible_option",
    };
  } else {
    chosen = winner;
  }

  let clarity: CliffDecision["clarity"];
  if (runnerUp === undefined || input.remainingSteps.confident || runnerUp.totalMicroUsd > chosen.totalMicroUsd * (1 + margin)) {
    clarity = "clear";
  } else {
    clarity = "unclear";
  }

  const reasons: string[] = [`chosen:${chosen.action}`, `clarity:${clarity}`];
  for (const o of options) {
    if (!o.feasible && o.reason !== undefined) reasons.push(`${o.action}:${o.model}:${o.reason}`);
  }

  return { chosen, options, clarity, reasons };
}

/**
 * Whether the cliff decision should run for the next request (spec 6.1): the projected input reaches
 * the next price tier, or the projected worst case would exceed the remaining budget.
 */
export function shouldCheckCliff(input: {
  schedule: PriceSchedule;
  currentInputTokens: number;
  projectedInputTokens: number;
  worstCaseMicroUsd: number;
  remainingBudgetMicroUsd: number;
}): boolean {
  const cliff = nextCliff(input.schedule, input.currentInputTokens);
  if (cliff !== null && input.projectedInputTokens >= cliff) return true;
  return input.worstCaseMicroUsd > input.remainingBudgetMicroUsd;
}
