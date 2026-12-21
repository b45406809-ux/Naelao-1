import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderIngressMemory } from "./NaelaoAgentDO.js";

describe("renderIngressMemory", () => {
  it("keeps only high-confidence bounded reference context", () => {
    const rendered = renderIngressMemory([
      { text: "unrelated low score", score: 0.79 },
      { text: "launch budget is 100", score: 0.91, relevance_score: 0.93 },
      { text: "another admitted fact", score: 0.8 },
    ]);
    expect(rendered).toContain("launch budget is 100");
    expect(rendered).toContain("another admitted fact");
    expect(rendered).not.toContain("unrelated low score");
  });

  it("caps individual entries and total context", () => {
    const rendered = renderIngressMemory(
      Array.from({ length: 10 }, (_, index) => ({ text: `${index}-${"x".repeat(1000)}`, score: 1 })),
    );
    expect(rendered?.length).toBeLessThanOrEqual(4000);
    expect(rendered?.split("\n").length).toBeLessThanOrEqual(6);
  });

  it("filters personal rows to the active actor and retains bounded source identifiers", () => {
    const rendered = renderIngressMemory([
      { id: "own-fact", layer: "structured_fact", user_id: "alice", source_updated_at: "2026-11-18T00:00:00.000Z", text: "Alice's permitted preference", score: 0.95 },
      { id: "other-fact", layer: "episodic", user_id: "bob", text: "Bob's private detail", score: 1 },
      { id: "space-fact", layer: "structured_fact", text: "Shared approved fact", score: 0.9 },
    ], "alice");
    expect(rendered).toContain("id=own-fact");
    expect(rendered).toContain("layer=structured_fact");
    expect(rendered).toContain("source_updated_at=2026-11-18T00:00:00.000Z");
    expect(rendered).toContain("Shared approved fact");
    expect(rendered).not.toContain("Bob's private detail");
    expect(rendered).not.toContain("other-fact");
  });

  it("excludes actor-attributed personal rows when the run has no actor", () => {
    expect(renderIngressMemory([{ user_id: "alice", text: "private", score: 1 }])).toBeUndefined();
  });
});

// D05.8.1: the planner-first framing rewrites body.goal before the run starts. Memory recall and
// the automatic fabric/episodic notes must use the user's own words, never the framed contract.
describe("original goal reaches memory", () => {
  const source = readFileSync(fileURLToPath(new URL("./NaelaoAgentDO.ts", import.meta.url)), "utf8");
  const framingIndex = source.indexOf("body.goal = framePlannerFirstGoal(");

  it("captures the user goal before planner-first framing rewrites it", () => {
    const capture = source.indexOf("const userGoal = body.goal");
    expect(capture).toBeGreaterThan(-1);
    expect(capture).toBeLessThan(framingIndex);
  });

  it("recalls with the user goal, not the framed goal", () => {
    expect(source).toMatch(/recall\(\{\s*\.\.\.\(userId \? \{ userId \} : \{\}\),\s*text: userGoal,/);
    expect(source).not.toMatch(/recall\(\{[^}]*text: body\.goal,/s);
  });

  it("stores fabric and episodic notes from the user goal only", () => {
    expect(source).toContain("buildRunDigest({\n              goal: userGoal,");
    expect(source).toContain("text: `Goal: ${userGoal.slice(0, 300)}");
    expect(source).not.toContain("Goal: ${body.goal.slice(0, 300)}");
  });
});
