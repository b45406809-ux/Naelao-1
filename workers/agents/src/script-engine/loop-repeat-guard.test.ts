import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

describe("repeat and no-progress guards", () => {
  it("executes a failing identical action once, stops at six stalls, and names the blocker in the summary", async () => {
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => ["workspace.publish"],
      disclosureGroups: () => [],
      activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: false, error: "workspace_publish_denied", tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    let decisions = 0;
    const reasoner = { decide: vi.fn(async () => {
      decisions++;
      if (decisions <= 6) return { action: "run", name: "workspace.publish", params: { path: "report.md" } };
      return { action: "answer", text: "I could not publish report.md because workspace_publish_denied blocked the action." };
    }) };

    const result = await runScriptLoop({} as never, tools as never, reasoner as never, [], {
      goal: "publish report.md", maxSteps: 20, maxStallSteps: 6,
    } as never);

    expect(tools.run).toHaveBeenCalledTimes(1);
    expect(decisions).toBe(7); // six bounded loop decisions, then one closing summary
    expect(result.result?.output).toContain("workspace_publish_denied");
    expect(result.result?.output).toContain("could not publish report.md");
    expect(result.notes.join(" ")).toContain("no progress for several steps");
  });
});
