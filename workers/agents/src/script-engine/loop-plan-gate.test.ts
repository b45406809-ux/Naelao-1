import { describe, expect, it, vi } from "vitest";
import { applyPlanOp } from "./prebuilt/plan.js";
import { runScriptLoop } from "./loop.js";

function harness(decisions: unknown[]) {
  const env: Record<string, unknown> = {};
  const tools = {
    find: vi.fn(async () => []),
    availableOperations: () => ["plan.open_edit", "plan.set", "plan.close_edit", "plan.start_step", "plan.complete_step"],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: vi.fn(async (name: string, params: Record<string, unknown>) => {
      env.plan = env.plan ?? { steps: [] };
      applyPlanOp(env.plan as never, name, params);
      return { ok: true, output: { operation: name }, tier: 1 as const, duration_ms: 1, tokens_used: 0 };
    }),
  };
  const reasoner = { decide: vi.fn(async () => decisions.shift()) };
  return { env, tools, reasoner };
}

describe("committed plan gate", () => {
  it("refuses one premature answer, gives the open step back to the model, then accepts completion", async () => {
    const f = harness([
      { action: "run", name: "plan.open_edit", params: {} },
      { action: "run", name: "plan.set", params: { steps: ["Publish the report"] } },
      { action: "run", name: "plan.close_edit", params: {} },
      { action: "answer", text: "Done." },
      { action: "run", name: "plan.start_step", params: { step: "s1-publish-the-report" } },
      { action: "run", name: "plan.complete_step", params: { step: "s1-publish-the-report" } },
      { action: "answer", text: "The report is published." },
    ]);
    const result = await runScriptLoop(f.env as never, f.tools as never, f.reasoner as never, [], { goal: "publish the report", maxSteps: 12 } as never);

    expect(result.result?.output).toBe("The report is published.");
    expect(f.reasoner.decide).toHaveBeenCalledTimes(7);
    expect(result.notes.filter(note => note.includes("plan step(s) still open — refused"))).toHaveLength(1);
    const seen = f.reasoner.decide.mock.calls.map((call) => (call as unknown[])[0] as { plan?: { now?: { id: string }; next?: { id: string } } });
    expect(seen[3]?.plan?.next?.id).toBe("s1-publish-the-report");
    expect(seen[5]?.plan?.now?.id).toBe("s1-publish-the-report");
    const reask = f.reasoner.decide.mock.calls[4]?.[0] as { priorSteps?: Array<{ error?: string }> };
    expect(reask.priorSteps?.some(step => step.error?.includes("plan.complete_step"))).toBe(true);
    expect((f.env.plan as { steps: Array<{ done: boolean }> }).steps[0]?.done).toBe(true);
  });

  it("allows an honest partial answer on the final budget turn with an open plan step", async () => {
    const f = harness([
      { action: "run", name: "plan.open_edit", params: {} },
      { action: "run", name: "plan.set", params: { steps: ["Publish the report"] } },
      { action: "run", name: "plan.close_edit", params: {} },
      { action: "answer", text: "I could not publish the report because the run budget ended." },
    ]);
    const result = await runScriptLoop(f.env as never, f.tools as never, f.reasoner as never, [], {
      goal: "publish the report", maxSteps: 4,
    } as never);

    expect(result.result?.output).toBe("I could not publish the report because the run budget ended.");
    expect(result.notes.some(note => note.includes("tried to answer with 1 plan step(s) still open — refused"))).toBe(false);
    expect((f.env.plan as { steps: Array<{ done: boolean }> }).steps[0]?.done).toBe(false);
  });
});
