import { describe, expect, it } from "vitest";
import { DEFAULT_PLAN_CATALOG } from "@naelao/billing-core";
import {
  addPlan, blankClass, copyClass, customerPrice, duplicatePlan, errorsByPlan, isDirty, movePlan, nextPlanId, parseNumberInput,
  priceRange, removePlan, setPlanField, slugifyClassId, toDraft, validateDraft, windowAmounts,
} from "./plan-class-editor";

const seed = DEFAULT_PLAN_CATALOG.personal_assistant!;

describe("plan-class-editor ops", () => {
  it("a blank class is valid with one plan", () => {
    const d = blankClass("starter_kit", "Starter kit");
    expect(d.plans).toHaveLength(1);
    expect(validateDraft(d).ok).toBe(true);
  });

  it("adds a plan that keeps the ladder valid, with a fresh id", () => {
    const d = addPlan(blankClass("c1", "C one"));
    expect(d.plans.map((p) => p.level)).toEqual(["A", "B"]);
    expect(validateDraft(d).ok).toBe(true);
  });

  it("duplicates after the source with a unique id (and flags the equal price until edited)", () => {
    const d = duplicatePlan(toDraft(seed), 1);
    expect(d.plans).toHaveLength(5);
    expect(d.plans[2]!.level).toBe("B_2");
    expect(new Set(d.plans.map((p) => p.level)).size).toBe(5);
    expect(validateDraft(d).ok).toBe(false);
    const fixed = setPlanField(setPlanField(d, 2, "naelaoMonthlyUsd", 30), 2, "includedCredits", 1600);
    expect(validateDraft(fixed).ok).toBe(true);
  });

  it("removes and moves plans, never below one plan or off the ends", () => {
    const d = toDraft(seed);
    expect(removePlan(d, 0).plans.map((p) => p.level)).toEqual(["B", "C", "D"]);
    expect(removePlan(blankClass("c1", "C one"), 0).plans).toHaveLength(1);
    expect(movePlan(d, 0, -1)).toBe(d);
    expect(movePlan(d, 3, 1)).toBe(d);
    expect(movePlan(d, 1, 1).plans.map((p) => p.level)).toEqual(["A", "C", "B", "D"]);
  });

  it("moving a plan out of price order is invalid", () => {
    expect(validateDraft(movePlan(toDraft(seed), 1, 1)).ok).toBe(false);
  });

  it("sets nested fields without mutating the original", () => {
    const d = toDraft(seed);
    const next = setPlanField(d, 0, "capacity.voice", true);
    expect(next.plans[0]!.capacity.voice).toBe(true);
    expect(d.plans[0]!.capacity.voice).toBe(false);
    expect(setPlanField(d, 0, "windows.perDayPct", 99).plans[0]!.windows.perDayPct).toBe(99);
  });

  it("empty or bad numbers fail validation instead of becoming 0", () => {
    expect(Number.isNaN(parseNumberInput(""))).toBe(true);
    const bad = setPlanField(toDraft(seed), 0, "includedCredits", parseNumberInput(""));
    const result = validateDraft(bad);
    expect(result.ok).toBe(false);
    expect(windowAmounts(bad.plans[0]!).per5h).toBeNaN();
  });

  it("slugifies and picks plan ids", () => {
    expect(slugifyClassId("My Class!")).toBe("my_class");
    expect(slugifyClassId("9 lives")).toBe("c_9_lives");
    expect(nextPlanId([{ level: "A" }, { level: "B" }] as never)).toBe("C");
  });

  it("copies a class under a new id and tracks dirtiness", () => {
    const copy = copyClass(seed, "assistant_copy", "Assistant copy");
    expect(copy.id).toBe("assistant_copy");
    expect(validateDraft(copy).ok).toBe(true);
    expect(isDirty(toDraft(seed), seed)).toBe(false);
    expect(isDirty(setPlanField(toDraft(seed), 0, "name", "X"), seed)).toBe(true);
  });

  it("computes customer prices and price range", () => {
    const plan = seed.plans[0]!;
    expect(customerPrice(plan, 0)).toBe(9);
    expect(customerPrice(plan, 50)).toBe(13.5);
    expect(customerPrice(plan, 100)).toBe(18);
    expect(priceRange(seed)).toEqual({ min: 9, max: 249 });
  });

  it("groups errors by plan number", () => {
    const g = errorsByPlan(["plan 2: price must be 0-100000 USD", "plan ids must be unique within the class"]);
    expect(g.general).toEqual(["plan ids must be unique within the class"]);
    expect(g.byPlan.get(1)).toEqual(["price must be 0-100000 USD"]);
  });
});
