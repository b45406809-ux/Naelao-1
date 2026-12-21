import { describe, expect, it } from "vitest";
import { PLANNER_FIRST_PROTOCOL, PLANNER_TOOL_NAMES } from "./planner-first.js";

// D07.8.1 / D07.P1.a: the planner protocol must name only tools the planner actually has. The
// planner has no shell, so a Bash instruction was refused and wasted a step.
describe("planner protocol matches planner tools", () => {
  it("never tells the planner to use Bash", () => {
    expect(PLANNER_FIRST_PROTOCOL).not.toMatch(/\bBash\b/);
  });

  it("names only planner tools when it mentions a tool", () => {
    const mentioned = new Set(PLANNER_FIRST_PROTOCOL.match(/\b(?:Read|Glob|Grep|Delegate|Discover|Naelao|AskUser|Show|Bash|Write|Edit|Shell)\b/g) ?? []);
    const unknown = [...mentioned].filter((name) => !PLANNER_TOOL_NAMES.includes(name as never));
    expect(unknown).toEqual([]);
  });

  // D06.8.13 AskUser rule: an ambiguous, destructive or person-only decision is asked first, not guessed from the workspace.
  it("makes AskUser the first tool call for ambiguous or person-only requests, without inspecting first", () => {
    expect(PLANNER_FIRST_PROTOCOL).toContain("the first tool call is the AskUser tool with the questions");
    expect(PLANNER_FIRST_PROTOCOL).toContain("do not inspect the workspace first to guess");
    expect(PLANNER_FIRST_PROTOCOL).toContain("never ask in plain text");
  });

  it("routes coordination commands through the Naelao tool", () => {
    expect(PLANNER_FIRST_PROTOCOL).toContain("Naelao tool");
    expect(PLANNER_FIRST_PROTOCOL).toContain("goal plan --json");
    expect(PLANNER_FIRST_PROTOCOL).not.toContain("'naelao goal plan");
  });
});
