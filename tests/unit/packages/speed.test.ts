import { describe, it, expect } from "vitest";
import {
  SPEED_LEVELS,
  isSpeedLevel,
  speedOptions,
  speedMultiplier,
  openRouterRoutingForSpeed,
  priceForSpeed,
  OPENROUTER_CHEAPEST_PROVIDER_ROUTING,
} from "@naelao/billing-core";

describe("speed tiers", () => {
  it("standard is the cheapest non-4-bit routing at x1", () => {
    expect(speedMultiplier("standard")).toBe(1);
    expect(speedMultiplier(undefined)).toBe(1);
    expect(openRouterRoutingForSpeed("standard")).toEqual({ provider: { ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider } });
  });

  it("faster tiers cost more, never route to 4-bit endpoints, and return fresh objects", () => {
    const multipliers = SPEED_LEVELS.map((level) => speedMultiplier(level));
    expect([...multipliers].sort((a, b) => a - b)).toEqual(multipliers);
    for (const level of SPEED_LEVELS) {
      const routing = openRouterRoutingForSpeed(level);
      expect(routing.provider.quantizations).toEqual(["fp8", "fp16", "bf16", "unknown"]);
      routing.provider.quantizations.push("int4");
      expect(openRouterRoutingForSpeed(level).provider.quantizations).not.toContain("int4");
    }
    expect(openRouterRoutingForSpeed("ultra").provider.sort).toBe("throughput");
  });

  it("labels every non-base tier with its multiplier", () => {
    for (const option of speedOptions()) {
      expect(option.badge).toBe(option.multiplier === 1 ? "" : `×${option.multiplier}`);
    }
  });

  it("scales pricing by the tier so billing matches the badge", () => {
    const base = { inputUsdPerToken: 1e-7, outputUsdPerToken: 4e-7, rateCardVersion: "v" };
    expect(priceForSpeed(base, "standard")).toBe(base);
    const ultra = priceForSpeed(base, "ultra");
    expect(ultra.inputUsdPerToken).toBeCloseTo(1e-7 * speedMultiplier("ultra"));
    expect(ultra.outputUsdPerToken).toBeCloseTo(4e-7 * speedMultiplier("ultra"));
    expect(ultra.rateCardVersion).toBe("v");
  });

  it("validates levels", () => {
    expect(isSpeedLevel("very_fast")).toBe(true);
    expect(isSpeedLevel("warp")).toBe(false);
    expect(isSpeedLevel(undefined)).toBe(false);
  });
});
