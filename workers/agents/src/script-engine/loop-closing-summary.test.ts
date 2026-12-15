import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

describe("exhaustion closing summary", () => {
  it("makes one terminal summary call with every failed step after loop exhaustion", async () => {
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => ["reports.load", "reports.publish", "reports.verify"],
      disclosureGroups: () => [],
      activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async (name: string) => ({ ok: false, error: `${name}_blocked`, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    const decisions = [
      { action: "run", name: "reports.load", params: {} },
      { action: "run", name: "reports.publish", params: {} },
      // One final-turn action is refused when the no-progress budget is already exhausted.
      { action: "run", name: "reports.verify", params: {} },
    ];
    let usageSequence = 0;
    let reasoner: { lastUsage?: { input_tokens: number; output_tokens: number; generation_id: string }; decide: ReturnType<typeof vi.fn> };
    reasoner = { decide: vi.fn(async (input: Record<string, unknown>) => {
      reasoner.lastUsage = { input_tokens: 10, output_tokens: 2, generation_id: `gen-loop-${++usageSequence}` };
      if (decisions.length) return decisions.shift();
      expect(input.finalStep).toBe(true);
      const steps = input.priorSteps as Array<{ name: string; error?: string }>;
      expect(steps.filter(step => step.error).map(step => [step.name, step.error])).toEqual([
        ["reports.load", "reports.load_blocked"],
        ["reports.publish", "reports.publish_blocked"],
      ]);
      return { action: "answer", text: "Loading and publishing failed; verification did not run." };
    }) };

    const result = await runScriptLoop({} as never, tools as never, reasoner as never, [], {
      goal: "load, publish, and verify", maxSteps: 20, maxStallSteps: 3,
    } as never);

    expect(tools.run.mock.calls.map(([name]) => name)).toEqual(["reports.load", "reports.publish"]);
    expect(reasoner.decide).toHaveBeenCalledTimes(4); // three bounded turns and exactly one summary
    expect(result.result?.output).toBe("Loading and publishing failed; verification did not run.");
    expect(result.result?.provider_generation_ids).toEqual(["gen-loop-1", "gen-loop-2", "gen-loop-3", "gen-loop-4"]);
    expect(result.result?.cost_unknown).toBe(true);
    expect(result.notes.some(note => note.includes("composed a closing summary after exhausting its steps"))).toBe(true);
  });
});
