import { describe, expect, it } from "vitest";
import { compactSteps, foldLiveRun, publishLiveRun, subscribeLiveRun } from "./live-run-bus";

describe("live-run-bus", () => {
  it("compacts repeated neighbours and keeps the tail", () => {
    expect(compactSteps(["Thinking", "Thinking", "Ran search", " ", "Thinking", "Ran fetch", "Composed a final answer"], 3)).toEqual([
      "Thinking",
      "Ran fetch",
      "Composed a final answer",
    ]);
  });

  it("delivers snapshots to subscribers until unsubscribed", () => {
    if (typeof window === "undefined") return;
    const seen: string[] = [];
    const off = subscribeLiveRun((s) => seen.push(`${s.botId}:${(s.steps ?? []).length}:${s.running}`));
    publishLiveRun({ botId: "b1", running: true, steps: ["Thinking"] });
    off();
    publishLiveRun({ botId: "b2", running: false, steps: [] });
    expect(seen).toEqual(["b1:1:true"]);
  });

  it("keeps an ended run's steps and replaces them when a new run starts", () => {
    const running = foldLiveRun(undefined, { botId: "b", running: true, steps: ["Thinking", "Ran fetch"] });
    expect(running).toEqual({ running: true, steps: ["Thinking", "Ran fetch"] });
    const ended = foldLiveRun(running, { botId: "b", running: false, steps: [] });
    expect(ended).toEqual({ running: false, steps: ["Thinking", "Ran fetch"] });
    expect(foldLiveRun(ended, { botId: "b", running: false })).toEqual(ended);
    expect(foldLiveRun(ended, { botId: "b", running: true, steps: [] })).toEqual({ running: true, steps: [] });
  });
});
