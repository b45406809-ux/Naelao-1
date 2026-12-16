// P11 G9: model choice per bot with a cost preview (price per 1k tokens, estimate for a typical task).
import { describe, expect, it } from "vitest";
import { buildModelCatalogPreview, TYPICAL_TASK_TOKENS } from "./model-cost-preview.js";

describe("model cost preview (P11 G9)", () => {
  const catalog = buildModelCatalogPreview();

  it("lists every allowed model with GLM 5.3 Flash first and marked as default", () => {
    expect(catalog.models.map(m => m.model_id)[0]).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(catalog.models.find(m => m.model_id === "openrouter/z-ai/glm-5.3-flash")?.is_default).toBe(true);
    expect(catalog.models.filter(m => m.is_default)).toHaveLength(1);
    expect(catalog.models.length).toBeGreaterThanOrEqual(5);
  });

  it("prices per 1k tokens as the list price divided by one thousand", () => {
    const glm = catalog.models.find(m => m.model_id === "openrouter/z-ai/glm-5.3-flash");
    expect(glm?.input_usd_per_1k_tokens).toBeCloseTo(0.000105, 9);
    expect(glm?.output_usd_per_1k_tokens).toBeCloseTo(0.00034, 9);
  });

  it("estimates a typical task from the same token budget for every model", () => {
    expect(TYPICAL_TASK_TOKENS).toEqual({ input: 4_000, output: 1_000 });
    const glm = catalog.models.find(m => m.model_id === "openrouter/z-ai/glm-5.3-flash");
    const opus = catalog.models.find(m => m.model_id === "openrouter/anthropic/claude-opus-5.5");
    expect(glm?.estimated_cost_per_typical_task_usd).toBeCloseTo(0.00076, 6);
    expect(opus!.estimated_cost_per_typical_task_usd).toBeGreaterThan(glm!.estimated_cost_per_typical_task_usd * 10);
  });
});
