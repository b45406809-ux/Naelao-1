import { describe, expect, it } from "vitest";
import { buildBotTotals, buildDailyBotSeries, parseAnalyticsWindowDays } from "./analytics-rollup";

describe("analytics rollup", () => {
  it("zero-fills every day and splits runs by bot", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const series = buildDailyBotSeries(3, [
      { day: "2026-12-07", project_id: "p1", runs: 2, credits: 5 },
      { day: "2026-12-07", project_id: null, runs: 1, credits: null },
      { day: "2026-11-01", project_id: "p1", runs: 9, credits: 9 },
    ], now);
    expect(series.map((d) => d.day)).toEqual(["2026-12-05", "2026-12-06", "2026-12-07"]);
    expect(series[2]).toEqual({ day: "2026-12-07", runs: 3, credits: 5, by_bot: [{ bot_id: "p1", runs: 2, credits: 5 }, { bot_id: null, runs: 1, credits: 0 }] });
    expect(series[0]?.runs).toBe(0);
  });

  it("names bots and the Space assistant", () => {
    const totals = buildBotTotals([
      { project_id: null, completed: 1, failed: 0, credits: 1 },
      { project_id: "p1", completed: 3, failed: 1, credits: 8 },
      { project_id: "gone", completed: 0, failed: 1, credits: null },
    ], new Map([["p1", "Stock bot"]]));
    expect(totals.map((t) => [t.name, t.runs, t.success_rate])).toEqual([["Stock bot", 4, 0.75], ["Space assistant", 1, 1], ["Removed bot", 1, 0]]);
  });

  it("parses windows", () => {
    expect(parseAnalyticsWindowDays("14d")).toBe(14);
    expect(parseAnalyticsWindowDays("bogus")).toBe(7);
  });
});
