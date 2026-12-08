import { describe, expect, it } from "vitest";
import {
  ACCOUNTS_PER_PROFILE, DEFAULT_PLAN_CATALOG, PLAN_CLASSES, sharedComputerAccountLimit, PLAN_LEVELS, SANDBOX_PROFILE_ORDER, buildPlanCatalog, validatePlanClass, BUILDER_MARKUP_RANGE, classPlan, drawCredits, evaluateSpaceUsage,
  quotePlanChange, retailMonthlyUsd, templatePlanOffers, validateTemplateBilling, windowCredits, windowsApplyTo,
} from "./plan-classes.js";

describe("plan classes catalog", () => {
  it("every class has four plans that only go up: price, credits, capacity", () => {
    for (const cls of Object.values(PLAN_CLASSES)) {
      for (let i = 1; i < cls.plans.length; i++) {
        const lo = cls.plans[i - 1]!, hi = cls.plans[i]!;
        expect(hi.naelaoMonthlyUsd, `${cls.id} ${hi.level} price`).toBeGreaterThan(lo.naelaoMonthlyUsd);
        expect(hi.includedCredits, `${cls.id} ${hi.level} credits`).toBeGreaterThan(lo.includedCredits);
        for (const key of ["concurrentRuns", "workersPerRun", "projects", "seats", "alwaysOnSandboxes", "computerAccounts", "dedicatedComputers", "scheduledWorkflows", "phoneLines", "storageGb"] as const) {
          expect(hi.capacity[key], `${cls.id} ${hi.level} ${key}`).toBeGreaterThanOrEqual(lo.capacity[key]);
        }
        expect(SANDBOX_PROFILE_ORDER.indexOf(hi.capacity.sandboxProfile)).toBeGreaterThanOrEqual(SANDBOX_PROFILE_ORDER.indexOf(lo.capacity.sandboxProfile));
        if (lo.capacity.browser) expect(hi.capacity.browser).toBe(true);
        if (lo.capacity.voice) expect(hi.capacity.voice).toBe(true);
      }
    }
  });
  it("no plan starts at zero credits", () => {
    for (const cls of Object.values(PLAN_CLASSES)) for (const plan of cls.plans) expect(plan.includedCredits).toBeGreaterThan(0);
  });
});

describe("template billing and builder markup", () => {
  it("accepts a valid config and fills the default plan", () => {
    const v = validateTemplateBilling({ classId: "personal_assistant", shownPlans: ["C", "A", "B"], markupPct: 20 });
    expect(v).toEqual({ ok: true, config: { classId: "personal_assistant", shownPlans: ["A", "B", "C"], markupPct: 20, defaultPlan: "A" } });
  });
  it("rejects unknown class, too many plans, markup outside the range, bad default", () => {
    expect(validateTemplateBilling({ classId: "nope", shownPlans: ["A"], markupPct: 0 }).ok).toBe(false);
    expect(validateTemplateBilling({ classId: "developer", shownPlans: ["A", "B", "C", "D"], markupPct: 0 }).ok).toBe(false);
    expect(validateTemplateBilling({ classId: "developer", shownPlans: ["A"], markupPct: BUILDER_MARKUP_RANGE.maxPct + 1 }).ok).toBe(false);
    expect(validateTemplateBilling({ classId: "developer", shownPlans: ["A"], markupPct: -1 }).ok).toBe(false);
    expect(validateTemplateBilling({ classId: "developer", shownPlans: ["A", "B"], markupPct: 10, defaultPlan: "D" }).ok).toBe(false);
  });
  it("retail = Naelao price + markup; builder keeps the markup", () => {
    const plan = classPlan("personal_assistant", "B")!;
    expect(retailMonthlyUsd(plan, 0)).toBe(29);
    expect(retailMonthlyUsd(plan, 50)).toBe(43.5);
    const offers = templatePlanOffers({ classId: "personal_assistant", shownPlans: ["A", "B"], markupPct: 50, defaultPlan: "B" });
    expect(offers.map((o) => [o.level, o.retailMonthlyUsd, o.builderMonthlyUsd, o.isDefault])).toEqual([["A", 13.5, 4.5, false], ["B", 43.5, 14.5, true]]);
  });
  it("window credits are a share of the plan's credits", () => {
    expect(windowCredits(classPlan("personal_assistant", "C")!)).toEqual({ per5h: 400, perDay: 750, perWeek: 2250 });
  });
});

describe("space settings against the plan", () => {
  it("fits: ok; above: violations and the lowest plan that fits", () => {
    expect(evaluateSpaceUsage("personal_assistant", "B", { concurrentRuns: 2, browser: true })).toEqual({ ok: true });
    const r = evaluateSpaceUsage("personal_assistant", "A", { concurrentRuns: 3, voice: true, sandboxProfile: "standard-2" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.violations.map((v) => v.key).sort()).toEqual(["concurrentRuns", "sandboxProfile", "voice"]);
      expect(r.upgradeTo).toBe("C");
    }
  });
  it("upgrade suggestion respects the plans the template offers", () => {
    const r = evaluateSpaceUsage("personal_assistant", "A", { voice: true }, ["A", "B"]);
    expect(r).toMatchObject({ ok: false, upgradeTo: null });
  });
});

describe("plan changes and credits", () => {
  const cycle = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-31T00:00:00Z") };
  it("upgrade mid-cycle: prorated price and credits now", () => {
    const q = quotePlanChange({ classId: "personal_assistant", from: "B", to: "C", markupPct: 0, cycle, at: new Date("2026-12-21T00:00:00Z") });
    expect(q).toMatchObject({ kind: "upgrade", dueNowUsd: 16.67, creditsNow: 1166, nextRenewalUsd: 79 });
  });
  it("downgrade waits for the cycle end", () => {
    const q = quotePlanChange({ classId: "personal_assistant", from: "C", to: "A", markupPct: 10, cycle, at: new Date("2026-12-10T00:00:00Z") });
    expect(q).toMatchObject({ kind: "downgrade", dueNowUsd: 0, creditsNow: 0, nextRenewalUsd: 9.9, effectiveAt: cycle.end });
  });
  it("spends cycle allowance before FIFO top-ups; reports a shortfall and skips expired buckets", () => {
    const at = new Date("2026-12-15T00:00:00Z");
    const buckets = [
      { id: "topup-later", kind: "topup" as const, remaining: 960, expiresAt: new Date("2027-12-01T00:00:00Z") },
      { id: "topup-sooner", kind: "topup" as const, remaining: 40, expiresAt: new Date("2027-06-01T00:00:00Z") },
      { id: "plan", kind: "plan" as const, remaining: 50, expiresAt: cycle.end },
      { id: "old", kind: "plan" as const, remaining: 500, expiresAt: new Date("2026-12-01T00:00:00Z") },
    ];
    expect(drawCredits(buckets, 80, at)).toEqual({ draws: [{ id: "plan", credits: 50 }, { id: "topup-sooner", credits: 30 }], shortfall: 0 });
    expect(drawCredits(buckets, 120, at)).toEqual({ draws: [
      { id: "plan", credits: 50 }, { id: "topup-sooner", credits: 40 }, { id: "topup-later", credits: 30 },
    ], shortfall: 0 });
    expect(drawCredits(buckets, 2000, at).shortfall).toBe(950);
    expect(windowsApplyTo("plan")).toBe(true);
    expect(windowsApplyTo("topup")).toBe(false);
  });
});

describe("operator-defined classes", () => {
  const base = DEFAULT_PLAN_CATALOG.personal_assistant!.plans;
  const custom = {
    id: "real_estate", name: "Real estate", description: "Agents for brokers",
    plans: [
      { ...base[0], level: "solo", name: "Solo" },
      { ...base[1], level: "team", name: "Team" },
      { ...base[2], level: "office", name: "Office" },
      { ...base[3], level: "brokerage", name: "Brokerage" },
      { ...base[3], level: "network", name: "Network", naelaoMonthlyUsd: 999, includedCredits: 90000 },
    ],
  };
  it("accepts any number of plans with custom ids and drives offers, gating and quotes", () => {
    const v = validatePlanClass(custom);
    expect(v.ok).toBe(true);
    const { catalog, rejected } = buildPlanCatalog([custom, { id: "Bad Id" }]);
    expect(rejected.map((r) => r.id)).toEqual(["Bad Id"]);
    expect(validateTemplateBilling({ classId: "real_estate", shownPlans: ["team", "network", "office"], markupPct: 10 }, catalog))
      .toMatchObject({ ok: true, config: { shownPlans: ["team", "office", "network"], defaultPlan: "team" } });
    expect(evaluateSpaceUsage("real_estate", "solo", { voice: true }, undefined, catalog)).toMatchObject({ ok: false, upgradeTo: "office" });
    const cycle = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-31T00:00:00Z") };
    expect(quotePlanChange({ classId: "real_estate", from: "network", to: "solo", markupPct: 0, cycle, at: cycle.start, catalog }).kind).toBe("downgrade");
  });
  it("rejects plans that do not rise, drop capacity, or have bad windows", () => {
    const cheaper = { ...custom, plans: [custom.plans[1], { ...custom.plans[0], level: "x" }] };
    expect(validatePlanClass(cheaper)).toMatchObject({ ok: false });
    const dropsVoice = { ...custom, plans: [custom.plans[2], { ...custom.plans[3], capacity: { ...custom.plans[3]!.capacity, voice: false } }] };
    expect(validatePlanClass(dropsVoice).ok).toBe(false);
    const badWindows = { ...custom, plans: [{ ...custom.plans[0], windows: { per5hPct: 50, perDayPct: 10, perWeekPct: 40 } }] };
    expect(validatePlanClass(badWindows).ok).toBe(false);
    expect(validatePlanClass({ ...custom, plans: [{ ...custom.plans[0], includedCredits: 0 }] }).ok).toBe(false);
  });
  it("the seed catalog itself is valid", () => {
    for (const cls of Object.values(DEFAULT_PLAN_CATALOG)) expect(validatePlanClass(cls), cls.id).toMatchObject({ ok: true });
  });
});

describe("shared Space computer accounts", () => {
  it("the limit is the lower of the plan and what the computer size can run, never below one", () => {
    expect(sharedComputerAccountLimit({ computerAccounts: 6 }, "standard-2")).toBe(ACCOUNTS_PER_PROFILE["standard-2"]);
    expect(sharedComputerAccountLimit({ computerAccounts: 2 }, "standard-4")).toBe(2);
    expect(sharedComputerAccountLimit({ computerAccounts: 0 }, "lite")).toBe(1);
  });
  it("a stored class saved before computer accounts existed still validates with one account and no own computers", () => {
    const plan = DEFAULT_PLAN_CATALOG.developer!.plans[0]!;
    const { computerAccounts: _a, dedicatedComputers: _d, ...oldCapacity } = plan.capacity;
    const result = validatePlanClass({ id: "legacy", name: "Legacy", plans: [{ ...plan, capacity: oldCapacity }] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.planClass.plans[0]!.capacity).toMatchObject({ computerAccounts: 1, dedicatedComputers: 0 });
  });
  it("a Space asking for more accounts or own computers than its plan allows gets an upgrade suggestion", () => {
    const result = evaluateSpaceUsage("personal_assistant", "A", { computerAccounts: 3, dedicatedComputers: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.violations.map((v) => v.key).sort()).toEqual(["computerAccounts", "dedicatedComputers"]);
      expect(result.upgradeTo).toBe("C");
    }
  });
});
