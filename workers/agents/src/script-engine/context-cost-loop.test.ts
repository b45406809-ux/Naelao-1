import { describe, expect, it, vi } from "vitest";
import type { PriceSchedule } from "@naelao/billing-core";
import { runScriptLoop, type RunLoopOptions } from "./loop.js";
import { applyPlanOp } from "./prebuilt/plan.js";
import {
  effectiveCliffMode,
  projectNextInput,
  remainingBudgetFor,
  remainingStepsFromPlan,
  createContextCostState,
  recordCallUsage,
  type ContextCostLoopOptions,
} from "./context-cost-loop.js";
import type { CliffDecision } from "./context-cliff.js";

// Spec fixture (section 6.3 examples): tier 1 at $1/1M in and out, tier 2 from 100,001 at $2/1M.
const SPEC_SCHEDULE: PriceSchedule = {
  model: "test/model-a",
  tiers: [
    { fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 1 },
    { fromInputTokens: 100_001, inUsdPer1M: 2, outUsdPer1M: 2 },
  ],
  source: "fixture",
  observedAt: "2026-12-01T00:00:00Z",
};

// Loop fixture. Ruling: the cliff sits at 20,001 instead of 100,001 because the loop's per-call cap
// (MAX_REASONER_INPUT_TOKENS = 32,000) makes every option whose input passes 32,000 infeasible. With
// the 100,001 cliff no feasible option could ever exist inside a crossed cliff, so the loop tests
// could not exercise keep or compact. Same prices, lower threshold.
const LOOP_SCHEDULE: PriceSchedule = {
  model: "test/model-a",
  tiers: [
    { fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 1 },
    { fromInputTokens: 20_001, inUsdPer1M: 2, outUsdPer1M: 2 },
  ],
  source: "fixture",
  observedAt: "2026-12-01T00:00:00Z",
};
const CHEAP_SCHEDULE: PriceSchedule = {
  model: "test/model-b",
  tiers: [{ fromInputTokens: 0, inUsdPer1M: 0.5, outUsdPer1M: 0.5 }],
  source: "fixture",
  observedAt: "2026-12-01T00:00:00Z",
};
const current = { model: "test/model-a", schedule: LOOP_SCHEDULE, windowTokens: 1_000_000 };
const cheap = { model: "test/model-b", schedule: CHEAP_SCHEDULE, windowTokens: 1_000_000 };

type Step = { decision: Record<string, unknown>; input?: number; output?: number };

/** A reasoner and tool surface driven by a script indexed by decide() call number. */
function fixture(script: (n: number) => Step) {
  const inputs: string[] = [];
  const env: Record<string, unknown> = {};
  let n = 0;
  const tools = {
    find: vi.fn(async () => []),
    availableOperations: () => ["test.lookup", "read.file", "plan.open_edit", "plan.set", "plan.close_edit", "plan.start_step", "plan.complete_step"],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: vi.fn(async (name: string, params: Record<string, unknown>) => {
      if (name.startsWith("plan.")) {
        applyPlanOp(env.plan as never, name, params);
        return { ok: true, output: { operation: name }, tier: 1 as const, duration_ms: 1, tokens_used: 0 };
      }
      // Output is identical for identical calls unless the caller varies `distinct`.
      const output = { text: "x".repeat(1500), ...(params.distinct !== undefined ? { distinct: params.distinct } : {}) };
      return { ok: true, output, tier: 1 as const, duration_ms: 1, tokens_used: 0 };
    }),
  };
  const reasoner = {
    lastUsage: undefined as { input_tokens: number; output_tokens: number; cached_input_tokens: number } | undefined,
    decide: vi.fn(async (request: Record<string, unknown>) => {
      const copy = { ...request };
      delete copy.onDelta;
      // The snapshot carries Date.now(); normalise it so identical requests compare equal.
      inputs.push(JSON.stringify(copy).replace(/"timestamp":\d+/g, '"timestamp":0'));
      const step = script(n++);
      reasoner.lastUsage = { input_tokens: step.input ?? 1000, output_tokens: step.output ?? 200, cached_input_tokens: 0 };
      return step.decision;
    }),
  };
  return { env, tools, reasoner, inputs };
}

async function run(f: ReturnType<typeof fixture>, extra: Partial<RunLoopOptions> = {}) {
  return runScriptLoop(f.env as never, f.tools as never, f.reasoner as never, [], {
    goal: "check the lookup",
    maxSteps: 40,
    runId: "run-fixed",
    sessionId: "session-fixed",
    ...extra,
  } as never);
}

function contextCost(over: Partial<ContextCostLoopOptions> = {}): ContextCostLoopOptions {
  return {
    enabled: true,
    role: "worker",
    modelSelection: "auto",
    selectionMode: "openrouter_select",
    current,
    eligible: [cheap],
    remainingBudgetMicroUsd: 1_000_000_000_000,
    maxOutputTokens: 200,
    ...over,
  };
}

/** One open plan step; cliff crossed at decide call 3 with projected input 24,500. */
function oneOpenStep(n: number): Step {
  switch (n) {
    case 0: return { decision: { action: "run", name: "plan.open_edit", params: {} }, input: 11_000 };
    case 1: return { decision: { action: "run", name: "plan.set", params: { steps: ["Check the lookup"] } }, input: 15_500 };
    case 2: return { decision: { action: "run", name: "plan.close_edit", params: {} }, input: 20_000 };
    case 3: return { decision: { action: "run", name: "test.lookup", params: { q: "one" } }, input: 24_500 };
    case 4: return { decision: { action: "run", name: "plan.start_step", params: { step: "s1-check-the-lookup" } }, input: 24_500 };
    case 5: return { decision: { action: "run", name: "plan.complete_step", params: { step: "s1-check-the-lookup" } }, input: 24_500 };
    default: return { decision: { action: "answer", text: "Checked." }, input: 24_500 };
  }
}

/** Twenty open plan steps; inputs ramp 650 tokens per call, so the cliff is crossed at call 30 (projected 20,500). */
function twentyOpenSteps(n: number): Step {
  const input = 1_000 + 650 * n;
  if (n === 0) return { decision: { action: "run", name: "plan.open_edit", params: {} }, input };
  if (n === 1) {
    const steps = Array.from({ length: 20 }, (_, i) => `Step ${i + 1} of the plan`);
    return { decision: { action: "run", name: "plan.set", params: { steps } }, input };
  }
  if (n === 2) return { decision: { action: "run", name: "plan.close_edit", params: {} }, input };
  if (n < 31) return { decision: { action: "run", name: "read.file", params: { path: `file-${n}.md`, distinct: n } }, input };
  return { decision: { action: "answer", text: "Done." }, input };
}

function cliffTraces(result: { trace: Array<{ detail?: string; params?: unknown }> }): CliffDecision[] {
  return result.trace
    .filter((t) => t.detail === "context_cost_decision")
    .map((t) => (t.params as { cliff: CliffDecision }).cliff);
}

describe("context-cost-loop pure helpers", () => {
  it("chooses openrouter_select only for an auto worker using openrouter_select", () => {
    expect(effectiveCliffMode({ role: "planner", modelSelection: "auto", selectionMode: "openrouter_select" })).toBe("manual");
    expect(effectiveCliffMode({ role: "worker", modelSelection: "manual", selectionMode: "openrouter_select" })).toBe("manual");
    expect(effectiveCliffMode({ role: "worker", modelSelection: "auto", selectionMode: "manual" })).toBe("manual");
    expect(effectiveCliffMode({ role: "worker", selectionMode: "openrouter_select" })).toBe("manual");
    expect(effectiveCliffMode({ role: "worker", modelSelection: "auto", selectionMode: "openrouter_select" })).toBe("openrouter_select");
  });

  it("projects the next input from the median of the last three positive deltas", () => {
    const empty = projectNextInput([], 1500);
    expect(empty).toEqual({
      currentInputTokens: 0,
      projectedInputTokens: 0,
      growthPerStepTokens: 0,
      outputPerStepTokens: 1500,
      cachedFraction: 0,
    });

    const two = projectNextInput([{ input: 1000, output: 100, cachedInput: 0 }, { input: 1500, output: 300, cachedInput: 500 },
      { input: 2500, output: 200, cachedInput: 1000 }], 1500);
    // deltas 500 and 1000 -> median 750; outputs 100, 300, 200 -> median 200; cache 1000 / 2500.
    expect(two.currentInputTokens).toBe(2500);
    expect(two.growthPerStepTokens).toBe(750);
    expect(two.projectedInputTokens).toBe(3250);
    expect(two.outputPerStepTokens).toBe(200);
    expect(two.cachedFraction).toBeCloseTo(0.4, 10);

    // Only the last three positive deltas count: 100, 200, 100, 500 -> last three 200, 100, 500 -> median 200.
    const four = projectNextInput([1000, 1100, 1300, 1400, 1900].map((input) => ({ input, output: 10, cachedInput: 0 })), 1500);
    expect(four.growthPerStepTokens).toBe(200);
    expect(four.projectedInputTokens).toBe(2100);

    const single = projectNextInput([{ input: 800, output: 50, cachedInput: 0 }], 1500);
    expect(single.growthPerStepTokens).toBe(0);
    expect(single.projectedInputTokens).toBe(800);
  });

  it("counts open plan steps, and falls back to an unconfident estimate without a plan", () => {
    expect(remainingStepsFromPlan(undefined)).toEqual({ estimate: 5, confident: false });
    expect(remainingStepsFromPlan({ steps: [] })).toEqual({ estimate: 5, confident: false });
    expect(remainingStepsFromPlan({ steps: [{ done: true }, { done: false }, { done: false }] })).toEqual({ estimate: 2, confident: true });
  });

  it("never increases the remaining budget as spend accumulates", () => {
    const state = createContextCostState(contextCost({ remainingBudgetMicroUsd: 50_000 }));
    const seen = [remainingBudgetFor(state)];
    for (const input of [1_000, 2_000, 30_000]) {
      recordCallUsage(state, { input, output: 100, cachedInput: 0 });
      seen.push(remainingBudgetFor(state));
    }
    expect(seen[0]).toBe(50_000);
    expect(seen.every((value, i) => i === 0 || value <= seen[i - 1]!)).toBe(true);
    expect(seen.every((value) => value >= 0 && value <= 50_000)).toBe(true);
    expect(remainingBudgetFor(createContextCostState(contextCost({ remainingBudgetMicroUsd: 10 })))).toBe(10);
  });
});

describe("context-cost routing in the loop", () => {
  it("with the flag off, every reasoner request is byte-identical to the flag absent", async () => {
    const script = (n: number): Step => (n < 5
      ? { decision: { action: "run", name: "test.lookup", params: { q: `item-${n + 1}` } } }
      : { decision: { action: "answer", text: "All five looked up." } });

    const absent = fixture(script);
    await run(absent);
    const disabled = fixture(script);
    await run(disabled, { contextCost: contextCost({ enabled: false }) } as never);

    expect(absent.inputs).toHaveLength(6);
    expect(disabled.inputs).toEqual(absent.inputs);
  });

  it("with the flag on and one step left, keeps the current model and does not squeeze the history", async () => {
    const off = fixture(oneOpenStep);
    await run(off);
    const on = fixture(oneOpenStep);
    const result = await run(on, { contextCost: contextCost({ role: "planner", modelSelection: "manual", selectionMode: "manual" }) } as never);

    const decisions = cliffTraces(result);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.chosen.action).toBe("keep");
    expect(result.notes.some((note) => note.startsWith("context-cost: keep on test/model-a"))).toBe(true);
    expect(on.inputs).toEqual(off.inputs);
  });

  it("with the flag on and twenty steps left across a cliff, compacts and squeezes the history for that step", async () => {
    // Ruling: the token ceiling is raised so the run reaches the cliff; inputs ramp to ~20k per call.
    const shared = { maxSteps: 32, contextWindowTokens: 3000, maxTokens: 10_000_000 };
    const off = fixture(twentyOpenSteps);
    await run(off, shared as never);
    const on = fixture(twentyOpenSteps);
    const result = await run(on, { ...shared, contextCost: contextCost({ role: "planner", modelSelection: "manual", selectionMode: "manual" }) } as never);

    const decisions = cliffTraces(result);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.chosen.action).toBe("compact");
    expect(decisions[0]!.chosen.feasible).toBe(true);
    // Call 30 is the crossing call. Squeezing halves the steps block and the observation cap, so the
    // history sent on that call is smaller than the same call without the squeeze.
    expect(on.inputs[30]!.length).toBeLessThan(off.inputs[30]!.length);
    expect(result.notes.some((note) => note.startsWith("context-cost: compact on test/model-a"))).toBe(true);
  });

  it("a worker on manual model selection never switches, even with a much cheaper eligible model", async () => {
    const onSwitchModel = vi.fn();
    const f = fixture(oneOpenStep);
    const result = await run(f, { contextCost: contextCost({ modelSelection: "manual", onSwitchModel }) } as never);
    expect(onSwitchModel).not.toHaveBeenCalled();
    expect(cliffTraces(result)[0]!.chosen.action).not.toBe("switch");
  });

  it("a planner in auto mode with openrouter_select never switches, even with a much cheaper eligible model", async () => {
    const onSwitchModel = vi.fn();
    const f = fixture(oneOpenStep);
    const result = await run(f, { contextCost: contextCost({ role: "planner", onSwitchModel }) } as never);
    expect(onSwitchModel).not.toHaveBeenCalled();
    expect(cliffTraces(result)[0]!.options.every((option) => option.action !== "switch")).toBe(true);
  });

  it("a worker in auto mode with openrouter_select switches to the much cheaper eligible model", async () => {
    const onSwitchModel = vi.fn();
    const f = fixture(oneOpenStep);
    const result = await run(f, { contextCost: contextCost({ onSwitchModel }) } as never);
    expect(onSwitchModel).toHaveBeenCalledWith("test/model-b");
    expect(cliffTraces(result)[0]!.chosen.action).toBe("switch");
    expect(cliffTraces(result)[0]!.chosen.model).toBe("test/model-b");
  });

  it("an exhausted token budget still stops the loop through assessBudget, and the budget is not raised", async () => {
    // Ruling: assessBudget reports "final" once the next call's margin would not fit, so the ceiling is
    // only passed by a call made while the step was still open. Call 0 uses 3,000 tokens; call 1 is
    // taken at a non-final step and uses 8,000, so the budget is exhausted before call 2.
    const f = fixture((n) => (n === 0
      ? { decision: { action: "run", name: "test.lookup", params: { q: "one" } }, input: 3_000 }
      : n === 1
        ? { decision: { action: "run", name: "test.lookup", params: { q: "two" } }, input: 8_000 }
        : { decision: { action: "answer", text: "Stopped early." } }));
    const result = await run(f, { maxTokens: 10_000, contextCost: contextCost({ remainingBudgetMicroUsd: 1 }) } as never);

    expect(result.notes.some((note) => note.includes("stopped taking steps: used the whole 10000-token budget"))).toBe(true);
    const decisions = cliffTraces(result);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.every((decision) => decision.chosen.feasible === false)).toBe(true);
  });

  it("with the flag on, repeated observations are folded by compactSteps with dedupeObservations", async () => {
    const script = (n: number): Step => (n === 0
      ? { decision: { action: "run", name: "read.file", params: { path: "a.md", offset: 0 } } }
      : n === 1
        ? { decision: { action: "run", name: "read.file", params: { path: "a.md", offset: 1 } } }
        : { decision: { action: "answer", text: "Read it." } });

    const off = fixture(script);
    await run(off);
    const on = fixture(script);
    await run(on, { contextCost: contextCost() } as never);

    expect(off.inputs[2]).not.toContain("[unchanged since step 1]");
    expect(on.inputs[2]).toContain("[unchanged since step 1]");
  });
});
