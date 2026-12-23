import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

// A "finish now" from the fast check must not stop the model showing what it just made (seen live: a picture was
// generated, never shown, and the run failed).
describe("showing a result on the final step", () => {
  it("runs ui.render after System One says to finalize, then answers", async () => {
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => ["image.generate", "ui.render"],
      disclosureGroups: () => [],
      activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: { path: "images/a.jpg" }, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    const decisions = [
      { action: "run", name: "image.generate", params: { prompt: "a circle" } },
      { action: "run", name: "ui.render", params: { component: "image", props: { path: "images/a.jpg" } } },
      { action: "answer", text: "Here is your circle." },
    ];
    const reasoner = { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "done" }) };
    const fastDecision = { choice: vi.fn(async () => ({ value: "MERGE_PR", confidence: 0.9, provider: "jev" })) };

    const result = await runScriptLoop({ fastDecision } as never, tools as never, reasoner as never, [], { goal: "make a circle and show it", maxSteps: 10 } as never);

    expect(tools.run.mock.calls.map((call) => (call as unknown[])[0])).toEqual(["image.generate", "ui.render"]);
    expect(result.result?.output).toBe("Here is your circle.");
  });
});
