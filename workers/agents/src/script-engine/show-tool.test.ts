import { describe, expect, it } from "vitest";
import { decisionFromToolCall, decisionTools } from "./reasoner";

describe("planner Show tool", () => {
  it("maps to ui.render, lifting flat props", () => {
    expect(decisionFromToolCall({ name: "Show", arguments: { component: "table", columns: ["a"], rows: [[1]], doing: "x" } }))
      .toEqual({ action: "run", name: "ui.render", params: { component: "table", props: { columns: ["a"], rows: [[1]] }, doing: "x" } });
    expect(decisionFromToolCall({ name: "Show", arguments: { component: "table", props: { columns: ["a"], rows: [] }, doing: "x" } }))
      .toMatchObject({ name: "ui.render", params: { props: { columns: ["a"], rows: [] } } });
  });
  it("is offered only where ui.render is available", () => {
    expect(decisionTools(undefined, ["Read", "ui.render"]).map((t) => t.name)).toContain("Show");
    expect(decisionTools(undefined, ["Read"]).map((t) => t.name)).not.toContain("Show");
  });
});
