import { describe, expect, it } from "vitest";
import { applyPlanSpeedPolicy, providerRoutingFor, PLAN_SPEED_POLICY, SPEED_CHOICE_UNAVAILABLE_REASON } from "./provider-policy.js";
import { SPEED_LEVELS, openRouterRoutingForSpeed, type SpeedLevel } from "./speed.js";

const EXPECTED: Record<"free" | "growth" | "business" | "enterprise", Record<SpeedLevel, { speed: SpeedLevel; downgraded: boolean }>> = {
  free: {
    standard: { speed: "standard", downgraded: false },
    fast: { speed: "standard", downgraded: true },
    very_fast: { speed: "standard", downgraded: true },
    ultra: { speed: "standard", downgraded: true },
  },
  growth: {
    standard: { speed: "standard", downgraded: false },
    fast: { speed: "standard", downgraded: true },
    very_fast: { speed: "standard", downgraded: true },
    ultra: { speed: "standard", downgraded: true },
  },
  business: {
    standard: { speed: "standard", downgraded: false },
    fast: { speed: "fast", downgraded: false },
    very_fast: { speed: "very_fast", downgraded: false },
    ultra: { speed: "ultra", downgraded: false },
  },
  enterprise: {
    standard: { speed: "standard", downgraded: false },
    fast: { speed: "fast", downgraded: false },
    very_fast: { speed: "very_fast", downgraded: false },
    ultra: { speed: "ultra", downgraded: false },
  },
};

describe("provider policy: plan speed table", () => {
  it("only business and enterprise may pick speed", () => {
    expect(PLAN_SPEED_POLICY).toEqual({
      free: { canPickSpeed: false },
      growth: { canPickSpeed: false },
      business: { canPickSpeed: true },
      enterprise: { canPickSpeed: true },
    });
  });

  for (const plan of ["free", "growth", "business", "enterprise"] as const) {
    for (const requested of SPEED_LEVELS) {
      it(`${plan} + ${requested} -> ${EXPECTED[plan][requested].speed}, downgraded=${EXPECTED[plan][requested].downgraded}`, () => {
        const decision = providerRoutingFor({ plan, requestedSpeed: requested });
        expect(decision.speed).toBe(EXPECTED[plan][requested].speed);
        expect(decision.downgraded).toBe(EXPECTED[plan][requested].downgraded);
        expect(decision.routing).toEqual(openRouterRoutingForSpeed(decision.speed));
      });
    }
  }
});

describe("provider policy: downgrades", () => {
  it("free + ultra is downgraded with the owner-facing reason", () => {
    const decision = providerRoutingFor({ plan: "free", requestedSpeed: "ultra" });
    expect(decision.speed).toBe("standard");
    expect(decision.downgraded).toBe(true);
    expect(decision.reason).toBe(SPEED_CHOICE_UNAVAILABLE_REASON);
  });

  it("growth, starter and pro + fast are downgraded to standard", () => {
    for (const plan of ["growth", "starter", "pro"]) {
      const decision = providerRoutingFor({ plan, requestedSpeed: "fast" });
      expect(decision.speed).toBe("standard");
      expect(decision.downgraded).toBe(true);
    }
  });

  it("never upgrades: a standard request on a plan that cannot pick is not a downgrade", () => {
    const decision = providerRoutingFor({ plan: "free", requestedSpeed: "standard" });
    expect(decision.downgraded).toBe(false);
    expect("reason" in decision).toBe(false);
  });
});

describe("provider policy: allowed picks", () => {
  it("business + ultra keeps ultra and omits the reason key", () => {
    const decision = providerRoutingFor({ plan: "business", requestedSpeed: "ultra" });
    expect(decision.speed).toBe("ultra");
    expect(decision.downgraded).toBe(false);
    expect("reason" in decision).toBe(false);
  });

  it("enterprise with no requested speed runs standard, not downgraded", () => {
    const decision = providerRoutingFor({ plan: "enterprise" });
    expect(decision.speed).toBe("standard");
    expect(decision.downgraded).toBe(false);
    expect("reason" in decision).toBe(false);
  });

  it("a worker spawned from a business run at very_fast keeps very_fast", () => {
    expect(providerRoutingFor({ plan: "business", requestedSpeed: "very_fast" }).speed).toBe("very_fast");
  });
});

describe("provider policy: plan normalization", () => {
  for (const plan of ["platinum", null, undefined]) {
    it(`${String(plan)} is treated as free`, () => {
      const decision = providerRoutingFor({ plan, requestedSpeed: "fast" });
      expect(decision.speed).toBe("standard");
      expect(decision.downgraded).toBe(true);
      expect(decision.reason).toBe(SPEED_CHOICE_UNAVAILABLE_REASON);
    });
  }
});

describe("provider policy: invalid requested speed", () => {
  for (const plan of ["free", "growth", "business", "enterprise"]) {
    for (const requestedSpeed of ["warp", 3]) {
      it(`${plan} + ${String(requestedSpeed)} -> standard, not downgraded`, () => {
        const decision = providerRoutingFor({ plan, requestedSpeed });
        expect(decision.speed).toBe("standard");
        expect(decision.downgraded).toBe(false);
        expect("reason" in decision).toBe(false);
      });
    }
  }
});

describe("provider policy: routing object", () => {
  it("routing matches openRouterRoutingForSpeed and never includes 4-bit quantizations", () => {
    for (const plan of ["free", "growth", "business", "enterprise", "platinum", null, undefined]) {
      for (const requested of SPEED_LEVELS) {
        const decision = providerRoutingFor({ plan, requestedSpeed: requested });
        expect(decision.routing).toEqual(openRouterRoutingForSpeed(decision.speed));
        expect(decision.routing.provider.quantizations).not.toContain("int4");
        expect(decision.routing.provider.quantizations).not.toContain("fp4");
      }
    }
  });

  it("two calls return distinct routing objects", () => {
    const a = providerRoutingFor({ plan: "business", requestedSpeed: "fast" });
    const b = providerRoutingFor({ plan: "business", requestedSpeed: "fast" });
    expect(a.routing).not.toBe(b.routing);
    expect(a.routing.provider).not.toBe(b.routing.provider);
    expect(a.routing.provider.quantizations).not.toBe(b.routing.provider.quantizations);
    a.routing.provider.quantizations.push("int4");
    expect(b.routing.provider.quantizations).not.toContain("int4");
    expect(providerRoutingFor({ plan: "business", requestedSpeed: "fast" }).routing.provider.quantizations).not.toContain("int4");
  });
});

describe("provider policy: plan speed gate (applyPlanSpeedPolicy)", () => {
  it("flag off: any plan may pick any speed, unchanged, with no downgrade key", () => {
    for (const plan of ["free", "growth", "business", "enterprise", "platinum", null, undefined]) {
      for (const requested of SPEED_LEVELS) {
        const gate = applyPlanSpeedPolicy({ enabled: false, plan, requestedSpeed: requested });
        expect(gate.speed).toBe(requested === "standard" ? undefined : requested);
        expect("downgrade" in gate).toBe(false);
      }
    }
  });

  it("flag off + free + ultra keeps ultra", () => {
    const gate = applyPlanSpeedPolicy({ enabled: false, plan: "free", requestedSpeed: "ultra" });
    expect(gate.speed).toBe("ultra");
    expect("downgrade" in gate).toBe(false);
  });

  it("flag off + standard is undefined", () => {
    expect(applyPlanSpeedPolicy({ enabled: false, plan: "pro", requestedSpeed: "standard" }).speed).toBeUndefined();
  });

  it("flag on + free + ultra is downgraded to standard with the reason", () => {
    const gate = applyPlanSpeedPolicy({ enabled: true, plan: "free", requestedSpeed: "ultra" });
    expect(gate.speed).toBeUndefined();
    expect(gate.downgrade).toEqual({ requested: "ultra", effective: "standard", reason: SPEED_CHOICE_UNAVAILABLE_REASON });
  });

  it("flag on + pro + fast is downgraded", () => {
    const gate = applyPlanSpeedPolicy({ enabled: true, plan: "pro", requestedSpeed: "fast" });
    expect(gate.speed).toBeUndefined();
    expect(gate.downgrade?.requested).toBe("fast");
    expect(gate.downgrade?.effective).toBe("standard");
  });

  it("flag on + business + very_fast keeps very_fast with no downgrade", () => {
    const gate = applyPlanSpeedPolicy({ enabled: true, plan: "business", requestedSpeed: "very_fast" });
    expect(gate.speed).toBe("very_fast");
    expect("downgrade" in gate).toBe(false);
  });

  it("flag on + enterprise + no speed is undefined with no downgrade", () => {
    const gate = applyPlanSpeedPolicy({ enabled: true, plan: "enterprise", requestedSpeed: undefined });
    expect(gate.speed).toBeUndefined();
    expect("downgrade" in gate).toBe(false);
  });

  it("flag on + null plan + fast is downgraded", () => {
    const gate = applyPlanSpeedPolicy({ enabled: true, plan: null, requestedSpeed: "fast" });
    expect(gate.speed).toBeUndefined();
    expect(gate.downgrade?.effective).toBe("standard");
  });
});
