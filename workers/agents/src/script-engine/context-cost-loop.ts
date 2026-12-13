/**
 * Context-cost routing hooks for the agent loop (spec WP7). Pure helpers: no I/O, no clock, no model
 * calls. The loop owns the state and calls these before each reasoner.decide when the flag is on.
 *
 * Rulings (recorded for the WP7 report):
 * - Compaction for the cliff estimate is the deterministic digest, so summaryCallMicroUsd is 0 and the
 *   compacted size is the projected input minus half the steps block (what squeezeStepLimits removes).
 * - remainingSteps comes from the committed plan's open steps; without a plan it is 5 and unconfident.
 * - Usage that the provider did not report is not recorded (it would look like a zero-input call).
 * - The remaining budget is the inherited budget minus spend measured here; it never grows.
 */
import { requestCostMicroUsd, worstCaseRequestMicroUsd } from "@naelao/billing-core";
import { decideContextAction, shouldCheckCliff, type CliffDecision, type CliffInput, type ModelOption } from "./context-cliff.js";
import { MAX_REASONER_INPUT_TOKENS } from "./request-context-budget.js";
import { squeezeStepLimits, type StepContextLimits } from "./step-context.js";

/** Host-supplied switches and facts for one run. Absent or disabled = request bytes unchanged. */
export interface ContextCostLoopOptions {
  enabled: boolean;
  role: "planner" | "worker";
  modelSelection?: "manual" | "auto"; // default "manual"
  selectionMode?: "manual" | "openrouter_select"; // what the host can actually send; default "manual"
  current: ModelOption; // the model serving this run
  eligible?: ModelOption[]; // worker pool eligible set, excluding current
  remainingBudgetMicroUsd: number; // inherited budget at loop start
  maxOutputTokens: number;
  onSwitchModel?: (model: string) => void; // host pins the next request's model (R3 after)
}

export type CliffMode = "manual" | "openrouter_select";

/** R5/R6: only an auto worker whose host can send openrouter_select may consider switching. */
export function effectiveCliffMode(
  opts: Pick<ContextCostLoopOptions, "role" | "modelSelection" | "selectionMode">,
): CliffMode {
  return opts.role === "worker" && (opts.modelSelection ?? "manual") === "auto" && opts.selectionMode === "openrouter_select"
    ? "openrouter_select"
    : "manual";
}

/** One reasoner call's reported usage, as the loop records it. */
export interface CallUsage {
  input: number;
  output: number;
  cachedInput: number;
}

export interface Projection {
  currentInputTokens: number;
  projectedInputTokens: number;
  growthPerStepTokens: number;
  outputPerStepTokens: number;
  cachedFraction: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** Projects the next request's input from this run's measured calls. */
export function projectNextInput(history: CallUsage[], maxOutputTokens: number): Projection {
  const last = history[history.length - 1];
  const currentInputTokens = last?.input ?? 0;
  const deltas: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const delta = history[i]!.input - history[i - 1]!.input;
    if (delta > 0) deltas.push(delta);
  }
  const growthPerStepTokens = deltas.length === 0 ? 0 : median(deltas.slice(-3));
  const outputs = history.slice(-3).map((call) => call.output);
  const outputPerStepTokens = outputs.length === 0 ? maxOutputTokens : median(outputs);
  const rawFraction = last && last.input > 0 ? last.cachedInput / last.input : 0;
  return {
    currentInputTokens,
    projectedInputTokens: currentInputTokens + growthPerStepTokens,
    growthPerStepTokens,
    outputPerStepTokens,
    cachedFraction: Math.min(1, Math.max(0, rawFraction)),
  };
}

/** Open plan steps are the remaining-work estimate; without a plan the estimate is unknown. */
export function remainingStepsFromPlan(plan?: { steps: Array<{ done: boolean }> }): { estimate: number; confident: boolean } {
  if (!plan || plan.steps.length === 0) return { estimate: 5, confident: false };
  return { estimate: plan.steps.filter((step) => !step.done).length, confident: true };
}

export interface ContextCostState {
  current: ModelOption;
  eligible: ModelOption[];
  mode: CliffMode;
  initialBudgetMicroUsd: number;
  maxOutputTokens: number;
  calls: CallUsage[];
  spentMicroUsd: number;
}

export function createContextCostState(opts: ContextCostLoopOptions): ContextCostState {
  const mode = effectiveCliffMode(opts);
  return {
    current: opts.current,
    eligible: mode === "openrouter_select" ? [...(opts.eligible ?? [])] : [],
    mode,
    initialBudgetMicroUsd: opts.remainingBudgetMicroUsd,
    maxOutputTokens: opts.maxOutputTokens,
    calls: [],
    spentMicroUsd: 0,
  };
}

/** Records one reported call: appended to the history and priced on the model that served it. */
export function recordCallUsage(state: ContextCostState, usage: CallUsage): void {
  state.calls.push(usage);
  state.spentMicroUsd += requestCostMicroUsd(state.current.schedule, {
    inputTokens: usage.input,
    cachedInputTokens: usage.cachedInput,
    outputTokens: usage.output,
  });
}

/** The inherited budget less measured spend. Never larger than the starting value. */
export function remainingBudgetFor(state: ContextCostState): number {
  return Math.max(0, state.initialBudgetMicroUsd - state.spentMicroUsd);
}

export interface ContextCostStep {
  /** Limits for this step's compactSteps call only. */
  limits: StepContextLimits;
  decision?: CliffDecision;
  note?: string;
  switchedTo?: string;
}

/**
 * Runs the cliff check for the next request. Returns the limits to use for this step, the decision
 * when one was made, and a model to pin when the decision is a switch.
 */
export function planContextCostStep(
  state: ContextCostState,
  input: { stepLimits: StepContextLimits; plan?: { steps: Array<{ done: boolean }> } },
): ContextCostStep {
  try {
    const projection = projectNextInput(state.calls, state.maxOutputTokens);
    const remaining = remainingBudgetFor(state);
    const worstCaseMicroUsd = worstCaseRequestMicroUsd(state.current.schedule, projection.projectedInputTokens, state.maxOutputTokens);
    const check = shouldCheckCliff({
      schedule: state.current.schedule,
      currentInputTokens: projection.currentInputTokens,
      projectedInputTokens: projection.projectedInputTokens,
      worstCaseMicroUsd,
      remainingBudgetMicroUsd: remaining,
    });
    if (!check) return { limits: input.stepLimits };

    const cliffInput: CliffInput = {
      mode: state.mode,
      current: state.current,
      eligible: state.mode === "openrouter_select" ? state.eligible : [],
      contextTokens: projection.projectedInputTokens,
      cachedFraction: projection.cachedFraction,
      growthPerStepTokens: projection.growthPerStepTokens,
      outputPerStepTokens: projection.outputPerStepTokens,
      remainingSteps: remainingStepsFromPlan(input.plan),
      // Ruling: a compaction rewrites the steps block, which squeezeStepLimits halves, so the saved
      // tokens are half the block. redoSteps is 1 (conservative).
      compaction: {
        summaryCallMicroUsd: 0,
        compactedTokens: Math.max(0, projection.projectedInputTokens - Math.floor(input.stepLimits.maxTokens / 2)),
        redoSteps: 1,
      },
      limits: { remainingBudgetMicroUsd: remaining, perCallMaxInputTokens: MAX_REASONER_INPUT_TOKENS },
    };
    const decision = decideContextAction(cliffInput);
    const { chosen } = decision;
    const note = `context-cost: ${chosen.action} on ${chosen.model} (${decision.clarity}, total ${chosen.totalMicroUsd} micro-USD)`;

    if (chosen.action === "switch" && state.mode === "openrouter_select") {
      const next = state.eligible.find((m) => m.model === chosen.model);
      if (next) {
        // The previous model becomes an eligible alternative for later steps.
        state.eligible = [...state.eligible.filter((m) => m.model !== next.model), state.current];
        state.current = next;
        return { limits: input.stepLimits, decision, note, switchedTo: next.model };
      }
    }
    if (chosen.action === "compact") return { limits: squeezeStepLimits(input.stepLimits), decision, note };
    return { limits: input.stepLimits, decision, note };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { limits: input.stepLimits, note: `context-cost: decision skipped (${message})` };
  }
}

