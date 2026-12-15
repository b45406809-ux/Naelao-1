import type { PriceSchedule } from "@naelao/billing-core";
import { describe, expect, it } from "vitest";
import { decideContextAction, shouldCheckCliff, type CliffInput, type ModelOption } from "./context-cliff.js";

const observedAt = "2026-12-01T00:00:00Z";

// Tier 1: $1 per 1M input and output tokens (1 micro-USD per token).
// Tier 2 (input from 100,001 tokens): $2 per 1M, i.e. 2 micro-USD per token.
const tiered: PriceSchedule = {
  model: "tiered",
  tiers: [
    { fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 1 },
    { fromInputTokens: 100_001, inUsdPer1M: 2, outUsdPer1M: 2 },
  ],
  source: "fixture",
  observedAt,
};

function flat(model: string, inUsdPer1M: number, outUsdPer1M: number, cacheReadUsdPer1M?: number): PriceSchedule {
  return {
    model,
    tiers: [
      cacheReadUsdPer1M === undefined
        ? { fromInputTokens: 0, inUsdPer1M, outUsdPer1M }
        : { fromInputTokens: 0, inUsdPer1M, outUsdPer1M, cacheReadUsdPer1M },
    ],
    source: "fixture",
    observedAt,
  };
}

function model(id: string, schedule: PriceSchedule, windowTokens = 1_000_000): ModelOption {
  return { model: id, schedule, windowTokens };
}

function base(over: Partial<CliffInput> = {}): CliffInput {
  return {
    mode: "manual",
    current: model("cur", tiered),
    eligible: [],
    contextTokens: 100_001,
    cachedFraction: 0,
    growthPerStepTokens: 0,
    outputPerStepTokens: 0,
    remainingSteps: { estimate: 1, confident: true },
    compaction: { summaryCallMicroUsd: 250_000, compactedTokens: 10_000, redoSteps: 1 },
    limits: { remainingBudgetMicroUsd: 10_000_000, perCallMaxInputTokens: 1_000_000 },
    ...over,
  };
}

function optionOf(input: CliffInput, action: string, id = input.current.model) {
  const found = decideContextAction(input).options.find((o) => o.action === action && o.model === id);
  if (!found) throw new Error(`missing option ${action}:${id}`);
  return found;
}

describe("decideContextAction", () => {
  it("keeps the current context when the job is nearly done and compaction costs more than the cliff premium", () => {
    // keep: 1 step at 100,001 input tokens on tier 2 = 100,001 x 2 = 200,002.
    // compact: 250,000 summary + 10,000 redo + 10,000 step at compacted size = 270,000.
    const d = decideContextAction(base());
    expect(optionOf(base(), "keep").totalMicroUsd).toBe(200_002);
    expect(optionOf(base(), "compact").totalMicroUsd).toBe(270_000);
    expect(d.chosen.action).toBe("keep");
    expect(d.chosen.totalMicroUsd).toBe(200_002);
    expect(d.clarity).toBe("clear");
    expect(d.reasons).toContain("chosen:keep");
  });

  it("compacts when many steps remain on the expensive tier", () => {
    // keep: 20 x 200,002 = 4,000,040.
    // compact: 250,000 + 10,000 redo + 20 x 10,000 = 460,000.
    const input = base({ remainingSteps: { estimate: 20, confident: true } });
    expect(optionOf(input, "keep").totalMicroUsd).toBe(4_000_040);
    expect(optionOf(input, "compact").totalMicroUsd).toBe(460_000);
    const d = decideContextAction(input);
    expect(d.chosen.action).toBe("compact");
    expect(d.chosen.totalMicroUsd).toBe(460_000);
  });

  it("offers switch options and picks a cheaper eligible model only in openrouter_select mode", () => {
    const pricey = flat("pricey", 3, 3);
    const cheap = flat("cheap", 1, 1);
    const input = base({
      current: model("pricey", pricey, 200_000),
      eligible: [model("cheap", cheap, 200_000)],
      contextTokens: 10_000,
      remainingSteps: { estimate: 5, confident: true },
      compaction: { summaryCallMicroUsd: 1_000_000, compactedTokens: 1_000, redoSteps: 0 },
    });

    // keep on pricey: 5 x 10,000 x 3 = 150,000; switch to cheap: 5 x 10,000 x 1 = 50,000.
    const select = decideContextAction({ ...input, mode: "openrouter_select" });
    expect(select.chosen.action).toBe("switch");
    expect(select.chosen.model).toBe("cheap");
    expect(select.chosen.totalMicroUsd).toBe(50_000);

    const manual = decideContextAction({ ...input, mode: "manual" });
    expect(manual.options.some((o) => o.action === "switch")).toBe(false);
    expect(manual.chosen.action).toBe("keep");
    expect(manual.chosen.totalMicroUsd).toBe(150_000);
  });

  it("uses the cache-read price so keep wins when cachedFraction is high", () => {
    // Single tier: $1 per 1M input, $0.1 per 1M cache read, no output.
    const cached: PriceSchedule = {
      model: "cached",
      tiers: [{ fromInputTokens: 0, inUsdPer1M: 1, outUsdPer1M: 0, cacheReadUsdPer1M: 0.1 }],
      source: "fixture",
      observedAt,
    };
    const common = {
      current: model("cached", cached),
      contextTokens: 100_000,
      remainingSteps: { estimate: 10, confident: true },
      compaction: { summaryCallMicroUsd: 100_000, compactedTokens: 50_000, redoSteps: 0 },
    };

    // cachedFraction 0: keep = 10 x 100,000 = 1,000,000; compact = 100,000 + 10 x 50,000 = 600,000.
    const cold = decideContextAction(base({ ...common, cachedFraction: 0 }));
    expect(cold.chosen.action).toBe("compact");
    expect(cold.chosen.totalMicroUsd).toBe(600_000);

    // cachedFraction 0.9: keep = 10 x (10,000 x 1 + 90,000 x 0.1) = 190,000;
    // compact = 100,000 + 50,000 (cold first step) + 9 x (5,000 + 4,500) = 235,500.
    const warm = decideContextAction(base({ ...common, cachedFraction: 0.9 }));
    expect(optionOf(base({ ...common, cachedFraction: 0.9 }), "keep").totalMicroUsd).toBe(190_000);
    expect(optionOf(base({ ...common, cachedFraction: 0.9 }), "compact").totalMicroUsd).toBe(235_500);
    expect(warm.chosen.action).toBe("keep");
  });

  it("marks options infeasible with a reason and never chooses them", () => {
    const input = base({
      current: model("cur", tiered, 50_000),
      contextTokens: 100_000,
      compaction: { summaryCallMicroUsd: 250_000, compactedTokens: 10_000, redoSteps: 1 },
    });
    const keep = optionOf(input, "keep");
    expect(keep.feasible).toBe(false);
    expect(keep.reason).toBe("exceeds_window");
    const d = decideContextAction(input);
    expect(d.chosen.action).toBe("compact");
    expect(d.chosen.feasible).toBe(true);
    expect(d.reasons).toContain("keep:cur:exceeds_window");
  });

  it("reports the per-call input limit as a reason", () => {
    const input = base({ limits: { remainingBudgetMicroUsd: 10_000_000, perCallMaxInputTokens: 50_000 } });
    const keep = optionOf(input, "keep");
    expect(keep.feasible).toBe(false);
    expect(keep.reason).toBe("exceeds_per_call_limit");
  });

  it("returns chosen compact with no_feasible_option when every option is infeasible", () => {
    const input = base({
      current: model("cur", tiered, 50_000),
      contextTokens: 100_000,
      compaction: { summaryCallMicroUsd: 250_000, compactedTokens: 60_000, redoSteps: 1 },
    });
    const d = decideContextAction(input);
    expect(d.chosen.action).toBe("compact");
    expect(d.chosen.feasible).toBe(false);
    expect(d.chosen.reason).toBe("no_feasible_option");
  });

  it("never chooses an option over the remaining budget, even when it is cheapest per token", () => {
    // Per token, switching to "cheap" is the cheapest option, but its total (3,000) is over the budget (2,500).
    const input = base({
      mode: "openrouter_select",
      current: model("cur", flat("cur", 1, 1)),
      eligible: [model("cheap", flat("cheap", 0.5, 0.5))],
      contextTokens: 2_000,
      remainingSteps: { estimate: 3, confident: true },
      compaction: { summaryCallMicroUsd: 100, compactedTokens: 500, redoSteps: 0 },
      limits: { remainingBudgetMicroUsd: 2_500, perCallMaxInputTokens: 1_000_000 },
    });
    // keep: 3 x 2,000 = 6,000; switch: 3 x 1,000 = 3,000; compact: 100 + 3 x 500 = 1,600.
    const d = decideContextAction(input);
    expect(d.chosen.action).toBe("compact");
    expect(d.chosen.totalMicroUsd).toBe(1_600);
    expect(d.reasons).toContain("keep:cur:over_budget");
    expect(d.reasons).toContain("switch:cheap:over_budget");
  });

  it("is unclear when totals are within the margin and the step count is not confident", () => {
    // keep: 5 x 10,000 = 50,000; compact: 5,000 + 5 x 10,000 = 55,000 (within 15%).
    const near = base({
      current: model("cur", flat("cur", 1, 0)),
      contextTokens: 10_000,
      remainingSteps: { estimate: 5, confident: false },
      compaction: { summaryCallMicroUsd: 5_000, compactedTokens: 10_000, redoSteps: 0 },
    });
    const unclear = decideContextAction(near);
    expect(unclear.clarity).toBe("unclear");
    expect(unclear.reasons).toContain("clarity:unclear");
    expect(decideContextAction({ ...near, remainingSteps: { estimate: 5, confident: true } }).clarity).toBe("clear");
    // compact at 70,000 is more than 15% above keep at 50,000.
    expect(decideContextAction({ ...near, compaction: { summaryCallMicroUsd: 20_000, compactedTokens: 10_000, redoSteps: 0 } }).clarity).toBe("clear");
  });

  it("breaks exact ties in favor of keep", () => {
    const tie = base({
      mode: "openrouter_select",
      current: model("cur", flat("cur", 1, 0)),
      eligible: [model("twin", flat("twin", 1, 0))],
      contextTokens: 10_000,
      remainingSteps: { estimate: 5, confident: true },
      compaction: { summaryCallMicroUsd: 0, compactedTokens: 10_000, redoSteps: 0 },
    });
    const d = decideContextAction(tie);
    expect(optionOf(tie, "keep").totalMicroUsd).toBe(50_000);
    expect(optionOf(tie, "compact").totalMicroUsd).toBe(50_000);
    expect(optionOf(tie, "switch", "twin").totalMicroUsd).toBe(50_000);
    expect(d.chosen.action).toBe("keep");
  });

  it("rejects invalid numeric inputs with a field-named error", () => {
    expect(() => decideContextAction(base({ cachedFraction: 1.5 }))).toThrow("invalid_cliff_input:cachedFraction");
    expect(() => decideContextAction(base({ contextTokens: Number.NaN }))).toThrow("invalid_cliff_input:contextTokens");
    expect(() => decideContextAction(base({ growthPerStepTokens: -1 }))).toThrow("invalid_cliff_input:growthPerStepTokens");
  });

  it("keeps the property invariants over seeded random inputs", () => {
    let seed = 20261211;
    const rand = () => {
      // mulberry32: deterministic PRNG, no dependency.
      seed = (seed + 0x6d2b79f5) | 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    const randomSchedule = (id: string): PriceSchedule => {
      const tierCount = int(1, 2);
      const tiers = [{ fromInputTokens: 0, inUsdPer1M: int(0, 5), outUsdPer1M: int(0, 5) }];
      if (tierCount === 2) tiers.push({ fromInputTokens: int(100, 6000), inUsdPer1M: int(0, 5), outUsdPer1M: int(0, 5) });
      return { model: id, tiers, source: "fixture", observedAt };
    };
    const randomModel = (id: string): ModelOption => ({ model: id, schedule: randomSchedule(id), windowTokens: int(1_000, 10_000) });

    for (let n = 0; n < 200; n++) {
      const contextTokens = int(0, 5_000);
      const eligibleCount = int(0, 3);
      const input: CliffInput = {
        mode: rand() < 0.5 ? "manual" : "openrouter_select",
        current: randomModel("cur"),
        eligible: Array.from({ length: eligibleCount }, (_, i) => randomModel(`m${i}`)),
        contextTokens,
        cachedFraction: rand(),
        growthPerStepTokens: int(0, 500),
        outputPerStepTokens: int(0, 200),
        remainingSteps: { estimate: int(1, 10), confident: rand() < 0.5 },
        compaction: { summaryCallMicroUsd: int(0, 20_000), compactedTokens: int(0, contextTokens), redoSteps: int(0, 3) },
        limits: { remainingBudgetMicroUsd: int(0, 100_000), perCallMaxInputTokens: int(1_000, 10_000) },
      };
      const d = decideContextAction(input);
      if (d.chosen.feasible) {
        expect(d.chosen.totalMicroUsd).toBeLessThanOrEqual(input.limits.remainingBudgetMicroUsd);
      } else {
        expect(d.chosen.reason).toBe("no_feasible_option");
      }
      for (const o of d.options) {
        if (d.chosen.feasible && o.feasible) expect(d.chosen.totalMicroUsd).toBeLessThanOrEqual(o.totalMicroUsd);
      }
      if (input.mode === "manual") expect(d.options.some((o) => o.action === "switch")).toBe(false);
    }
  });
});

describe("shouldCheckCliff", () => {
  const within = { remainingBudgetMicroUsd: 10_000 };

  it("is true when the projected input crosses the next cliff", () => {
    expect(
      shouldCheckCliff({ schedule: tiered, currentInputTokens: 50_000, projectedInputTokens: 100_001, worstCaseMicroUsd: 1_000, ...within }),
    ).toBe(true);
  });

  it("is false below the cliff when the worst case fits the budget", () => {
    expect(
      shouldCheckCliff({ schedule: tiered, currentInputTokens: 50_000, projectedInputTokens: 100_000, worstCaseMicroUsd: 1_000, ...within }),
    ).toBe(false);
  });

  it("is true when the worst case exceeds the remaining budget", () => {
    expect(
      shouldCheckCliff({ schedule: flat("one", 1, 1), currentInputTokens: 1_000, projectedInputTokens: 1_000, worstCaseMicroUsd: 20_000, ...within }),
    ).toBe(true);
  });

  it("is false for a one-tier schedule within budget", () => {
    expect(
      shouldCheckCliff({ schedule: flat("one", 1, 1), currentInputTokens: 1_000, projectedInputTokens: 5_000, worstCaseMicroUsd: 5_000, ...within }),
    ).toBe(false);
  });
});
