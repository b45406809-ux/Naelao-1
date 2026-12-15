import { describe, expect, it } from "vitest";
import { CATALOG_PLANS, planModelCatalog, worstCaseRequestMicroUsd, type PriceSchedule } from "@naelao/billing-core";
import type { OpenRouterModelCandidate } from "../shared/openrouter-model-catalog.js";
import { ELIGIBLE_SET_CAP, eligibleModels, type EligibleCandidate, type EligibleModelsInput } from "./eligible-models.js";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const FRESH = new Date(NOW - 60_000).toISOString();
const STALE = "2020-01-01T00:00:00.000Z";
const OUTSIDE_FREE_ID = "vendor/outside-free-catalog";
const FREE_IDS = planModelCatalog("free").map((entry) => entry.id);
const FREE_ID = FREE_IDS[0] as string;
const PINNED = `openrouter/${FREE_ID}`;
const ENTERPRISE_ONLY_ID = planModelCatalog("enterprise").find((entry) => !FREE_IDS.includes(entry.id))?.id;

const BASE_NEED: EligibleModelsInput["need"] = {
  modalities: ["text"],
  parameters: ["tools", "tool_choice"],
  contextTokens: 8_000,
  maxOutputTokens: 1_000,
};

/** A candidate that passes every check on the free plan with the default input. */
function candidate(id: string, overrides: Partial<EligibleCandidate> = {}): EligibleCandidate {
  const base: OpenRouterModelCandidate = {
    id,
    model: `openrouter/${id}`,
    name: id,
    contextLength: 256_000,
    promptPriceUsdPerToken: 1e-7,
    completionPriceUsdPerToken: 5e-7,
    inputModalities: ["text"],
    outputModalities: ["text"],
    supportedParameters: ["tools", "tool_choice"],
    catalogObservedAt: FRESH,
    payer: "platform",
  };
  return { ...base, ...overrides };
}

function input(overrides: Partial<EligibleModelsInput> = {}): EligibleModelsInput {
  return {
    role: "worker",
    plan: "free",
    payer: "platform",
    pinnedModel: PINNED,
    candidates: [],
    need: BASE_NEED,
    inheritedBudgetMicroUsd: 1_000_000,
    now: NOW,
    ...overrides,
  };
}

describe("eligibleModels: planner role (R6)", () => {
  it("returns only the pinned model and runs no checks, even on an empty or invalid candidate list", () => {
    expect(eligibleModels(input({ role: "planner", candidates: [] }))).toEqual({ models: [], excluded: [], pinned: PINNED });
    expect(eligibleModels(input({ role: "planner", candidates: [null as unknown as EligibleCandidate] })))
      .toEqual({ models: [], excluded: [], pinned: PINNED });
  });
});

describe("eligibleModels: first failing check is the exclusion reason", () => {
  // Each test breaks the named check and every later check it can coexist with, so a wrong
  // reason (a later check reporting first) would fail the assertion.

  it("payer_mismatch", () => {
    const cand = candidate(FREE_ID, {
      payer: "byok",
      catalogObservedAt: STALE,
      supportedParameters: ["tools"],
      contextLength: 200_000,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    const result = eligibleModels(input({ candidates: [cand], need: { ...BASE_NEED, contextTokens: 250_000 } }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "payer_mismatch" }] });
  });

  it("not_in_worker_pool", () => {
    const cand = candidate(OUTSIDE_FREE_ID, {
      catalogObservedAt: STALE,
      supportedParameters: ["tools"],
      contextLength: 200_000,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    const result = eligibleModels(input({ candidates: [cand], need: { ...BASE_NEED, contextTokens: 250_000 } }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "not_in_worker_pool" }] });
  });

  it("evidence_stale", () => {
    const cand = candidate(FREE_ID, {
      catalogObservedAt: STALE,
      supportedParameters: ["tools"],
      contextLength: 200_000,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    const result = eligibleModels(input({ candidates: [cand], need: { ...BASE_NEED, contextTokens: 250_000 } }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "evidence_stale" }] });
  });

  it("missing_modality", () => {
    const cand = candidate(FREE_ID, {
      supportedParameters: ["tools"],
      contextLength: 200_000,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    const result = eligibleModels(input({
      candidates: [cand],
      need: { ...BASE_NEED, modalities: ["text", "image"], contextTokens: 250_000 },
    }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "missing_modality" }] });
  });

  it("missing_parameter", () => {
    const cand = candidate(FREE_ID, {
      supportedParameters: ["tools"],
      contextLength: 200_000,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    const result = eligibleModels(input({ candidates: [cand], need: { ...BASE_NEED, contextTokens: 250_000 } }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "missing_parameter" }] });
  });

  it("window_too_small", () => {
    const cand = candidate(FREE_ID, {
      contextLength: 200_000,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    const result = eligibleModels(input({ candidates: [cand], need: { ...BASE_NEED, contextTokens: 250_000 } }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "window_too_small" }] });
  });

  it("price_unknown", () => {
    const cand = candidate(FREE_ID, { promptPriceUsdPerToken: -1, completionPriceUsdPerToken: -1 });
    const result = eligibleModels(input({ candidates: [cand] }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "price_unknown" }] });
  });

  it("over_inherited_budget", () => {
    // Worst case: (8000 + 1000) tokens at 1e-3 USD per token = 9 USD, above the 1 USD budget.
    const cand = candidate(FREE_ID, { promptPriceUsdPerToken: 1e-3, completionPriceUsdPerToken: 1e-3 });
    const result = eligibleModels(input({
      candidates: [cand],
      priceCeiling: { inUsdPerToken: 1e-7, outUsdPerToken: 1e-7 },
    }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "over_inherited_budget" }] });
  });

  it("over_price_ceiling", () => {
    // Worst case 3600 micro-USD, inside the 1 USD budget; only the price ceiling fails.
    const cand = candidate(FREE_ID, { promptPriceUsdPerToken: 2e-7, completionPriceUsdPerToken: 2e-6 });
    const result = eligibleModels(input({
      candidates: [cand],
      priceCeiling: { inUsdPerToken: 1e-7, outUsdPerToken: 1e-7 },
    }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "over_price_ceiling" }] });
  });
});

describe("eligibleModels: evidence and pool rules", () => {
  it("keeps evidence exactly 15 minutes old and excludes evidence one millisecond older", () => {
    const edge = new Date(NOW - 15 * 60_000).toISOString();
    const older = new Date(NOW - 15 * 60_000 - 1).toISOString();
    expect(eligibleModels(input({ candidates: [candidate(FREE_ID, { catalogObservedAt: edge })] })).models).toHaveLength(1);
    expect(eligibleModels(input({ candidates: [candidate(FREE_ID, { catalogObservedAt: older })] })).excluded)
      .toEqual([{ model: PINNED, reason: "evidence_stale" }]);
  });

  it("excludes a model outside the free catalog as not_in_worker_pool even on the enterprise plan", () => {
    if (!ENTERPRISE_ONLY_ID) throw new Error("expected an enterprise-only model in the plan snapshot");
    const cand = candidate(ENTERPRISE_ONLY_ID);
    const result = eligibleModels(input({ plan: "enterprise", candidates: [cand] }));
    expect(result).toEqual({ models: [], excluded: [{ model: cand.model, reason: "not_in_worker_pool" }] });
  });

  it("every model in the free catalog passes the pool check on every plan", () => {
    for (const plan of CATALOG_PLANS) {
      for (const id of FREE_IDS) {
        const result = eligibleModels(input({ plan, candidates: [candidate(id)] }));
        expect(result.excluded, `${plan} ${id}`).toEqual([]);
        expect(result.models.map((m) => m.model), `${plan} ${id}`).toEqual([`openrouter/${id}`]);
      }
    }
  });

  it("documents the freshness-rule prerequisite: a candidate without per-token prices is evidence_stale", () => {
    const cand = candidate(FREE_ID, { promptPriceUsdPerToken: undefined, completionPriceUsdPerToken: undefined });
    expect(eligibleModels(input({ candidates: [cand] })).excluded).toEqual([{ model: PINNED, reason: "evidence_stale" }]);
  });

  it("de-duplicates by model id, keeping the first occurrence", () => {
    const first = candidate(FREE_ID);
    const second = candidate(FREE_ID, { promptPriceUsdPerToken: 1e-6 });
    const withDuplicate = eligibleModels(input({ candidates: [first, second] }));
    const onlyFirst = eligibleModels(input({ candidates: [first] }));
    expect(withDuplicate).toEqual(onlyFirst);
    expect(withDuplicate.models).toHaveLength(1);
  });

  it("returns empty models and excluded for an empty candidate list", () => {
    expect(eligibleModels(input({ candidates: [] }))).toEqual({ models: [], excluded: [] });
  });
});

describe("eligibleModels: BYOK payer", () => {
  it("admits only the pinned model and excludes every other candidate as payer_mismatch", () => {
    const other = FREE_IDS[1] as string;
    const result = eligibleModels(input({
      payer: "byok",
      candidates: [candidate(FREE_ID, { payer: "byok" }), candidate(other, { payer: "byok" })],
    }));
    expect(result.models.map((m) => m.model)).toEqual([PINNED]);
    expect(result.excluded).toEqual([{ model: `openrouter/${other}`, reason: "payer_mismatch" }]);
  });
});

describe("eligibleModels: ordering and cap", () => {
  it("orders by worst-case cost, then by model id for equal cost", () => {
    const [low1, low2, high] = [FREE_IDS[0] as string, FREE_IDS[1] as string, FREE_IDS[2] as string];
    const cheap = { promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 5e-7 };
    const result = eligibleModels(input({
      candidates: [
        candidate(high, { promptPriceUsdPerToken: 1e-6, completionPriceUsdPerToken: 5e-6 }),
        candidate(low2, cheap),
        candidate(low1, cheap),
      ],
    }));
    const expected = [low1, low2].sort().map((id) => `openrouter/${id}`).concat(`openrouter/${high}`);
    expect(result.models.map((m) => m.model)).toEqual(expected);
    expect(result.models[0]?.worstCaseMicroUsd).toBe(result.models[1]?.worstCaseMicroUsd);
    expect(result.models[2]!.worstCaseMicroUsd).toBeGreaterThan(result.models[0]!.worstCaseMicroUsd);
  });

  it(`caps the eligible set at ${ELIGIBLE_SET_CAP} and does not report dropped models as excluded`, () => {
    expect(ELIGIBLE_SET_CAP).toBe(5);
    const ids = FREE_IDS.slice(0, Math.min(FREE_IDS.length, 7));
    const candidates = ids.map((id, index) => candidate(id, {
      promptPriceUsdPerToken: (index + 1) * 1e-7,
      completionPriceUsdPerToken: (index + 1) * 5e-7,
    }));
    const result = eligibleModels(input({ candidates }));
    expect(result.models).toHaveLength(Math.min(ids.length, ELIGIBLE_SET_CAP));
    expect(result.models.map((m) => m.model)).toEqual(ids.slice(0, ELIGIBLE_SET_CAP).map((id) => `openrouter/${id}`));
    expect(result.excluded).toEqual([]);
  });
});

describe("eligibleModels: price schedules", () => {
  it("uses a valid two-tier priceSchedule and resolves the tier from the request's input tokens", () => {
    const schedule: PriceSchedule = {
      model: PINNED,
      tiers: [
        { fromInputTokens: 0, inUsdPer1M: 0.1, outUsdPer1M: 0.5 },
        { fromInputTokens: 100_000, inUsdPer1M: 0.2, outUsdPer1M: 1 },
      ],
      source: "catalog",
      observedAt: FRESH,
    };
    const result = eligibleModels(input({
      candidates: [candidate(FREE_ID, { priceSchedule: schedule })],
      need: { ...BASE_NEED, contextTokens: 150_000 },
    }));
    expect(result.models).toHaveLength(1);
    expect(result.models[0]?.schedule).toEqual(schedule);
    expect(result.models[0]?.worstCaseMicroUsd).toBe(worstCaseRequestMicroUsd(schedule, 150_000, 1_000));
    expect(result.models[0]?.worstCaseMicroUsd).not.toBe(worstCaseRequestMicroUsd(schedule, 1_000, 1_000));
  });

  it("falls back to the per-token prices when priceSchedule is invalid", () => {
    const invalid = { model: PINNED, tiers: [], source: "catalog", observedAt: FRESH } as unknown as PriceSchedule;
    const result = eligibleModels(input({ candidates: [candidate(FREE_ID, { priceSchedule: invalid })] }));
    expect(result.models).toHaveLength(1);
    const tiers = result.models[0]?.schedule.tiers ?? [];
    expect(tiers).toHaveLength(1);
    expect(tiers[0]?.fromInputTokens).toBe(0);
    expect(tiers[0]?.inUsdPer1M).toBeCloseTo(0.1, 12);
    expect(tiers[0]?.outUsdPer1M).toBeCloseTo(0.5, 12);
  });

  it("excludes a candidate with an invalid priceSchedule and no usable per-token prices as price_unknown", () => {
    const invalid = { model: PINNED, tiers: [], source: "catalog", observedAt: FRESH } as unknown as PriceSchedule;
    const cand = candidate(FREE_ID, {
      priceSchedule: invalid,
      promptPriceUsdPerToken: -1,
      completionPriceUsdPerToken: -1,
    });
    expect(eligibleModels(input({ candidates: [cand] })).excluded).toEqual([{ model: PINNED, reason: "price_unknown" }]);
  });
});

describe("eligibleModels: input validation", () => {
  it("throws invalid_eligible_input for bad need or budget numbers", () => {
    expect(() => eligibleModels(input({ need: { ...BASE_NEED, contextTokens: -1 } })))
      .toThrow("invalid_eligible_input:contextTokens");
    expect(() => eligibleModels(input({ need: { ...BASE_NEED, maxOutputTokens: Number.NaN } })))
      .toThrow("invalid_eligible_input:maxOutputTokens");
    expect(() => eligibleModels(input({ inheritedBudgetMicroUsd: -1 })))
      .toThrow("invalid_eligible_input:inheritedBudgetMicroUsd");
    expect(() => eligibleModels(input({ inheritedBudgetMicroUsd: Number.POSITIVE_INFINITY })))
      .toThrow("invalid_eligible_input:inheritedBudgetMicroUsd");
  });
});
