import { describe, expect, it } from "vitest";
import { openRouterProviderRouting, OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "./openrouter-plan-catalog.js";
import { openRouterRoutingForSpeed } from "./speed.js";

describe("canonical OpenRouter provider routing", () => {
  it("applies non-4-bit routing to catalog and non-catalog models", () => {
    for (const model of ["openrouter/z-ai/glm-5.3-flash", "openrouter/vendor/not-in-plan"]) {
      expect(openRouterProviderRouting(model)?.provider).toEqual(OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider);
    }
    expect(openRouterProviderRouting("local/test")).toBeUndefined();
  });

  it("returns a deep copy so request mutation cannot alter the shared constant", () => {
    const routing = openRouterProviderRouting("openrouter/vendor/model")!;
    routing.provider.quantizations.push("fp4");
    routing.provider.preferred_min_throughput!.p90 = 1;
    expect(OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.quantizations).not.toContain("fp4");
    expect(OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.preferred_min_throughput.p90).toBe(50);
  });

  it("keeps every speed tier on the shared no-4-bit allowlist", () => {
    for (const tier of ["standard", "fast", "very_fast", "ultra"] as const) {
      expect(openRouterRoutingForSpeed(tier).provider.quantizations).toEqual(OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider.quantizations);
    }
  });
});
