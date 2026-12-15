import { describe, expect, it, vi } from "vitest";
import { runScriptLoop } from "./loop.js";

const tools = () => ({
  find: vi.fn(async () => []),
  availableOperations: () => [],
  disclosureGroups: () => [],
  activeCatalog: async () => [],
  resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
  run: vi.fn(async () => ({ ok: true, output: {}, tier: 1, duration_ms: 1, tokens_used: 0 })),
});
const appTools = [{ name: "addTodo", description: "Add a todo in the app" }];

describe("app tools in the loop", () => {
  it("pauses the run and asks the app to run the tool, without running it on Naelao", async () => {
    const t = tools();
    const requestAppTool = vi.fn(async () => ({ callId: "call-1", expiresAt: "2026-12-02T00:00:00Z" }));
    const reasoner = { decide: vi.fn(async () => ({ action: "run", name: "app.addTodo", params: { text: "milk" } })) };
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestAppTool }, appTools, appToolSource: "micro-app:todos" } as never,
      t as never, reasoner as never, [], { goal: "add milk", maxSteps: 3, sessionId: "s1" } as never);
    expect(t.run).not.toHaveBeenCalled();
    expect(requestAppTool).toHaveBeenCalledWith(expect.objectContaining({ name: "addTodo", args: { text: "milk" }, source: "micro-app:todos" }));
    expect(result.pending_question?.app_tool).toEqual({ call_id: "call-1", name: "addTodo", args: { text: "milk" }, source: "micro-app:todos" });
  });

  it("reports a failed step and keeps going when the call cannot be opened", async () => {
    const t = tools();
    const decide = vi.fn()
      .mockResolvedValueOnce({ action: "run", name: "app.addTodo", params: {} })
      .mockResolvedValue({ action: "answer", text: "done" });
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn(), requestAppTool: vi.fn(async () => ({ reason: "no user" })) }, appTools } as never,
      t as never, { decide } as never, [], { goal: "add", maxSteps: 3 } as never);
    expect(result.pending_question).toBeUndefined();
    expect(JSON.stringify(decide.mock.calls[1])).toContain("no user");
  });

  it("resumes with the app's result as a completed step", async () => {
    const seen: unknown[] = [];
    const decide = vi.fn(async (input: unknown) => { seen.push(input); return { action: "answer", text: "Added." }; });
    const result = await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() }, appTools } as never, tools() as never, { decide } as never, [], {
      goal: "add milk", maxSteps: 3,
      resumeSteps: [{ name: "app.addTodo", params: { text: "milk" }, ok: true, output: { id: 7 } }],
    } as never);
    expect(result.result?.ok).toBe(true);
    expect(JSON.stringify(seen[0])).toContain("app.addTodo");
  });
});
