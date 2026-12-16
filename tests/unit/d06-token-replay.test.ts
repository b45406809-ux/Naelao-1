import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAYOUTS, replayFixture } from "../../scripts/token-replay.mjs";

// D06.8.10 T1: the offline token replay runs on the synthetic t34 fixture, makes no model call, and
// its append layout keeps the same tokens while raising the shared prefix on later calls.
const ROOT = join(__dirname, "../..");
const fixturePath = join(ROOT, "tests/fixtures/t34/synthetic-goal-plan.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));

describe("D06.8.10 offline token replay", () => {
  it("labels the fixture synthetic and never presents it as a recorded run", () => {
    expect(fixture.label).toBe("synthetic");
    expect(String(fixture.source)).toMatch(/not a recorded t34 run/);
  });

  it("reserializes every call under both layouts with the same total tokens", () => {
    const result = replayFixture(fixture);
    expect(result.rows).toHaveLength(fixture.calls.length * 2);
    expect(result.totals.append).toBe(result.totals.recorded);
    expect(result.totals.recorded).toBeGreaterThan(0);
  });

  it("keeps the volatile step note out of the shared prefix, so later calls reuse more of the previous call", () => {
    const { rows } = replayFixture(fixture);
    const share = (layout: string, call: number) => rows.find((row) => row.layout === layout && row.call === call)!.sharedShare;
    expect(share("append", 3)).toBeGreaterThan(share("recorded", 3));
    expect(share("append", 2)).toBeGreaterThanOrEqual(share("recorded", 2));
  });

  it("moves every volatile note to the tail and keeps the final user message last", () => {
    for (const call of fixture.calls) {
      const laidOut = LAYOUTS.append(call.messages);
      expect(laidOut).toHaveLength(call.messages.length);
      const notes = laidOut.map((message, index) => ({ message, index })).filter(({ message }) => String(message.content ?? "").startsWith("[step "));
      expect(notes.every(({ index }) => index >= laidOut.length - 2)).toBe(true);
      expect(laidOut.at(-1)).toEqual(call.messages.at(-1));
    }
  });

  it("is deterministic and prints a per-call table from the command line", () => {
    expect(replayFixture(fixture)).toEqual(replayFixture(fixture));
    const output = execFileSync(process.execPath, [join(ROOT, "scripts/token-replay.mjs"), fixturePath], { encoding: "utf8" });
    expect(output).toContain("fixture label: synthetic");
    expect(output).toMatch(/append\s+3 researcher/);
  });
});
