import { describe, expect, it } from "vitest";
import { appToolHint, isAppToolSource, normalizeAppToolResult, validateAppTools } from "./app-tools.js";

describe("app tools", () => {
  it("accepts well-formed tools and refuses bad ones", () => {
    expect(validateAppTools(undefined)).toEqual([]);
    expect(validateAppTools([{ name: "addToCart", description: " Add an item ", parameters: { type: "object" } }]))
      .toEqual([{ name: "addToCart", description: "Add an item", parameters: { type: "object" } }]);
    expect(() => validateAppTools([{ name: "bad-name", description: "x" }])).toThrow(/app_tools_invalid/);
    expect(() => validateAppTools([{ name: "a", description: "x" }, { name: "a", description: "y" }])).toThrow(/duplicate/);
    expect(() => validateAppTools([{ name: "a", description: "" }])).toThrow(/description/);
    expect(() => validateAppTools(Array.from({ length: 21 }, (_, i) => ({ name: `t${i}`, description: "x" })))).toThrow(/at most 20/);
    expect(() => validateAppTools([{ name: "a", description: "x", parameters: { big: "x".repeat(9000) } }])).toThrow(/8 KB/);
  });

  it("checks sources and results", () => {
    expect(isAppToolSource("ag-ui")).toBe(true);
    expect(isAppToolSource("micro-app:crm")).toBe(true);
    expect(isAppToolSource("micro-app:../x")).toBe(false);
    expect(normalizeAppToolResult({ ok: true, output: { added: 1 } })).toEqual({ ok: true, output: { added: 1 } });
    expect(normalizeAppToolResult({ ok: false })).toMatchObject({ ok: false, error: expect.any(String) });
    expect(normalizeAppToolResult({ ok: true, output: "x".repeat(40_000) })).toMatchObject({ ok: true, output: { result_omitted: true } });
    expect(() => normalizeAppToolResult({ output: 1 })).toThrow("app_tool_result_invalid");
    expect(appToolHint({ name: "a", description: "Do a" })).toContain("No arguments");
  });
});

describe("AG-UI app tool calls", () => {
  it("turns a paused app-tool call into a frontend tool call and finishes the run", async () => {
    const { createAgUiTranslator } = await import("./ag-ui.js");
    const t = createAgUiTranslator({ threadId: "s1", runId: "r1", now: () => 1 });
    const events = t.push({
      status: "awaiting_approval",
      final_answer: "Waiting for your app to run addTodo.",
      pending_question: { question_id: "c1", question: "Waiting", app_tool: { call_id: "c1", name: "addTodo", args: { text: "milk" }, source: "ag-ui" } },
    });
    const types = events.map((e) => e.type);
    expect(types).toContain("TOOL_CALL_START");
    expect(events.find((e) => e.type === "TOOL_CALL_START")).toMatchObject({ toolCallId: "c1", toolCallName: "addTodo" });
    expect(events.find((e) => e.type === "TOOL_CALL_ARGS")).toMatchObject({ delta: JSON.stringify({ text: "milk" }) });
    expect(events.some((e) => e.type === "CUSTOM" && e.name === "naelao.waiting")).toBe(false);
    expect(types[types.length - 1]).toBe("RUN_FINISHED");
  });
});
