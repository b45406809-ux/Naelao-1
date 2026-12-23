import { describe, expect, it } from "vitest";
import { appendUiBlocks, splitUiBlocks, uiBlock, uiRendersFromSteps, validateUiRender } from "./generative-ui.js";
import { createAgUiTranslator } from "./ag-ui.js";

const table = { component: "table", props: { columns: ["Name", "Qty"], rows: [["Pens", 3]] } } as const;

describe("generative UI", () => {
  it("shows pictures only from the bot's own files", () => {
    expect(validateUiRender({ component: "image", props: { path: "/workspace/images/cat.png" } })).toMatchObject({ ok: true });
    for (const path of ["https://evil.example/x.png?leak=1", "//evil.example/x.png", "../other/cat.png", "data:image/png;base64,AA==", "notes.txt"])
      expect(validateUiRender({ component: "image", props: { path } })).toMatchObject({ ok: false });
  });
  it("accepts whitelisted components and refuses others", () => {
    expect(validateUiRender(table).ok).toBe(true);
    expect(validateUiRender({ component: "html", props: { html: "<script>" } })).toMatchObject({ ok: false });
    expect(validateUiRender({ component: "table", props: { columns: ["A"], rows: [["x", "y"]] } })).toMatchObject({ ok: false });
    expect(validateUiRender({ component: "chart", props: { kind: "pie", labels: ["a"], series: [{ name: "s", values: [1] }, { name: "t", values: [2] }] } })).toMatchObject({ ok: false });
    expect(validateUiRender({ component: "file", props: { name: "x", url: "javascript:alert(1)" } })).toMatchObject({ ok: false });
    expect(validateUiRender({ component: "file", props: { name: "x", url: "//evil.example/x" } })).toMatchObject({ ok: false });
    expect(validateUiRender({ component: "file", props: { name: "x", url: "/files/a.pdf" } }).ok).toBe(true);
    expect(validateUiRender({ component: "form", props: { fields: [{ name: "a", label: "A", type: "select" }] } })).toMatchObject({ ok: false });
    expect(validateUiRender({ component: "diff", props: { before: "a", after: "x".repeat(70_000) } })).toMatchObject({ ok: false });
  });

  it("round-trips renders through a saved message", () => {
    const answer = appendUiBlocks("Here you go.", [table as never]);
    expect(answer).toContain("```naelao-ui");
    expect(appendUiBlocks(answer, [table as never])).toBe(answer);
    const segments = splitUiBlocks(answer);
    expect(segments.map((s) => s.type)).toEqual(["text", "ui"]);
    expect(splitUiBlocks("```naelao-ui\n{\"component\":\"bad\"}\n```")).toEqual([{ type: "text", text: "```naelao-ui\n{\"component\":\"bad\"}\n```" }]);
    expect(uiBlock(table as never).split("\n")).toHaveLength(3);
  });

  it("collects successful ui.render calls from trace steps once each", () => {
    const steps = [
      { phase: "run", name: "ui.render", ok: true, params: table },
      { phase: "run", name: "ui.render", ok: true, params: table },
      { phase: "run", name: "ui.render", ok: false, params: { component: "metrics", props: { items: [{ label: "a", value: 1 }] } } },
      { phase: "run", name: "web.search", ok: true, params: table },
    ];
    expect(uiRendersFromSteps(steps)).toHaveLength(1);
  });
});

describe("AG-UI translator", () => {
  it("emits the run lifecycle, tool calls, UI and text deltas", () => {
    const t = createAgUiTranslator({ threadId: "th", runId: "r1", now: () => 1 });
    const first = t.push({ status: "running", live_steps: [{ seq: 1, phase: "reason", detail: "thinking" }], partial_answer: "Hel" });
    expect(first.map((e) => e.type)).toEqual(["RUN_STARTED", "CUSTOM", "STEP_STARTED", "STEP_FINISHED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "STATE_SNAPSHOT"]);
    const second = t.push({ status: "running", live_steps: [{ seq: 1, phase: "reason", detail: "thinking" }, { seq: 2, phase: "run", name: "ui.render", ok: true, params: table, output: "shown" }], partial_answer: "Hello" });
    expect(second.map((e) => e.type)).toEqual(["CUSTOM", "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END", "TOOL_CALL_RESULT", "CUSTOM", "TEXT_MESSAGE_CONTENT", "STATE_SNAPSHOT"]);
    expect(second.find((e) => e.type === "TEXT_MESSAGE_CONTENT")).toMatchObject({ delta: "lo" });
    expect(second.filter((e) => e.type === "CUSTOM")[1]).toMatchObject({ name: "naelao.ui", value: table });
    const last = t.push({ status: "completed", final_answer: "Hello!" });
    expect(last.map((e) => e.type)).toEqual(["TEXT_MESSAGE_CONTENT", "STATE_SNAPSHOT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
    expect(t.push({ status: "completed" })).toEqual([]);
  });

  it("reports failures and approvals", () => {
    const failed = createAgUiTranslator({ threadId: "th", runId: "r2" }).push({ status: "failed", error: "nope", error_code: "x" });
    expect(failed.at(-1)).toMatchObject({ type: "RUN_ERROR", message: "nope", code: "x" });
    const waiting = createAgUiTranslator({ threadId: "th", runId: "r3" }).push({ status: "awaiting_approval", pending_approval: { approval_id: "a" } });
    expect(waiting.map((e) => e.type).slice(-2)).toEqual(["CUSTOM", "RUN_FINISHED"]);
  });
});
