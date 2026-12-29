import { describe, expect, it } from "vitest";
import { applyPlanOp, planProgress } from "./prebuilt/plan.js";
import { boundReasonerRequestContext } from "./request-context-budget.js";
import type { PlanState } from "./types.js";

function board(...steps: string[]): PlanState {
  const state: PlanState = { steps: [] };
  applyPlanOp(state, "plan.open_edit", {});
  applyPlanOp(state, "plan.set", { steps });
  applyPlanOp(state, "plan.close_edit", {});
  return state;
}

describe("planProgress: where the run is and what comes next", () => {
  it("names the first step as next when nothing has started", () => {
    const view = planProgress(board("Find leads", "Write copy"))!;
    expect(view).toMatchObject({ total: 2, completed: 0, remaining: 2, next: { id: "s1-find-leads", text: "Find leads" } });
    expect(view.now).toBeUndefined();
    expect(view.steps.map((s) => s.status)).toEqual(["pending", "pending"]);
  });

  it("names the active step as now and the one after it as next", () => {
    const state = board("Find leads", "Write copy", "Send");
    applyPlanOp(state, "plan.start_step", { step: "Find leads" });
    applyPlanOp(state, "plan.complete_step", { step: "Find leads" });
    applyPlanOp(state, "plan.start_step", { step: "Write copy" });
    const view = planProgress(state)!;
    expect(view).toMatchObject({ completed: 1, remaining: 2, now: { text: "Write copy" }, next: { text: "Send" } });
    expect(view.steps.map((s) => s.status)).toEqual(["completed", "active", "pending"]);
  });

  it("has neither now nor next when every step is done, and no view without a plan", () => {
    const state = board("Only");
    applyPlanOp(state, "plan.start_step", { step: "Only" });
    applyPlanOp(state, "plan.complete_step", { step: "Only" });
    const view = planProgress(state)!;
    expect(view.remaining).toBe(0);
    expect(view.now).toBeUndefined();
    expect(view.next).toBeUndefined();
    expect(planProgress({ steps: [] })).toBeUndefined();
    expect(planProgress(undefined)).toBeUndefined();
  });

  it("keeps the position when an oversized request forces the step list out", () => {
    const state = board(...Array.from({ length: 40 }, (_, i) => `Step ${i} ${"x".repeat(400)}`));
    applyPlanOp(state, "plan.start_step", { step: state.steps[0]!.id });
    const bounded = boundReasonerRequestContext("system", JSON.stringify({ goal: "g", plan: planProgress(state) }), [], 128_000, 1500, 0, 2_000);
    const plan = (JSON.parse(bounded.user) as { plan: ReturnType<typeof planProgress> & object }).plan;
    expect(plan.steps).toBeUndefined();
    expect(plan).toMatchObject({ total: 40, remaining: 40 });
    expect(plan.now!.text.startsWith("Step 0")).toBe(true);
    expect(plan.next!.text.startsWith("Step 1")).toBe(true);
    expect(bounded.trimmedFields).toContain("plan");
  });
});
