import { describe, expect, it } from "vitest";
import { fromPcm16, PlaybackTracker, toBase64 } from "./realtime-call";

describe("PlaybackTracker", () => {
  const make = () => {
    const clock = { currentTime: 10 }, reports: Array<[string, number]> = [], stopped: string[] = [];
    const tracker = new PlaybackTracker(clock, (id, ms) => reports.push([id, ms]));
    const source = (name: string) => ({ stop: () => { stopped.push(name); } });
    return { clock, reports, stopped, tracker, source };
  };
  it("plays pieces end to end and reports a reply once it has all played", () => {
    const h = make();
    expect(h.tracker.add("a", 1, h.source("1"))).toBe(10);
    expect(h.tracker.add("a", 1, h.source("2"))).toBe(11);
    h.tracker.complete("a");
    h.clock.currentTime = 11.5; h.tracker.flush();
    expect(h.reports).toEqual([]);
    h.clock.currentTime = 12; h.tracker.flush(); h.tracker.flush();
    expect(h.reports).toEqual([["a", 2000]]);
  });
  it("says where an interrupted reply was cut", () => {
    const h = make();
    h.tracker.add("a", 2, h.source("1"));
    h.clock.currentTime = 10.5; h.tracker.interrupt();
    expect(h.reports).toEqual([["a", 500]]);
    expect(h.stopped).toEqual(["1"]);
  });
  it("round-trips 16-bit audio", () => {
    expect([...fromPcm16(toBase64(new Uint8Array([0x00, 0x40, 0x00, 0xc0])))]).toEqual([0.5, -0.5]);
  });
});
