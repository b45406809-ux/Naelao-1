import { afterEach, describe, expect, it, vi } from "vitest";
import { activeAppTools, clearAppTools, pendingAppToolCall, registerAppTools, runAppToolCall } from "./app-tools";

afterEach(() => clearAppTools());

describe("app tool registry", () => {
  it("sends the latest app's tools and runs a call in that app", async () => {
    const run = vi.fn(async (_name: string, args: Record<string, unknown>) => ({ ok: true, output: { added: args.text } }));
    registerAppTools("micro-app:todos", [{ name: "addTodo", description: "Add a todo" }], run);
    expect(activeAppTools()).toEqual({ app_tools: [{ name: "addTodo", description: "Add a todo" }], app_tool_source: "micro-app:todos" });
    const call = pendingAppToolCall({ question: "x", app_tool: { call_id: "c1", name: "addTodo", args: { text: "milk" }, source: "micro-app:todos" } })!;
    expect(await runAppToolCall(call)).toEqual({ ok: true, output: { added: "milk" } });
  });

  it("fails softly when the app is closed, throws, or does not answer", async () => {
    const call = { call_id: "c1", name: "addTodo", args: {}, source: "micro-app:todos" };
    expect((await runAppToolCall(call)).ok).toBe(false);
    const off = registerAppTools("micro-app:todos", [{ name: "addTodo", description: "Add" }], async () => { throw new Error("boom"); });
    expect(await runAppToolCall(call)).toEqual({ ok: false, error: "boom" });
    off();
    registerAppTools("micro-app:todos", [{ name: "addTodo", description: "Add" }], () => new Promise(() => undefined));
    expect((await runAppToolCall(call, 10)).error).toMatch(/did not answer/);
  });

  it("refuses invalid tools and ignores pending questions that are not app tools", () => {
    expect(() => registerAppTools("micro-app:todos", [{ name: "bad name", description: "x" }], async () => ({ ok: true }))).toThrow(/app_tools_invalid/);
    expect(pendingAppToolCall({ question: "Which?" })).toBeNull();
    expect(activeAppTools()).toBeNull();
  });
});
