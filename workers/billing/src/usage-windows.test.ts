import { describe, expect, it } from "vitest";
import { usageWeek, windowLimitMicros } from "./usage-windows.js";

const day = (value: string) => Date.parse(value);
const week = (anchor: string, now: string) => Object.values(usageWeek(anchor, day(now))).map(time => new Date(time).toISOString().slice(0, 10));

describe("usage windows", () => {
  it("sizes a week at a fifth of the monthly credits and 5 hours at a quarter of a week", () => {
    expect(["free", "growth", "business"].map(windowLimitMicros)).toEqual([
      { fiveHours: 150_000, week: 600_000 }, { fiveHours: 750_000, week: 3_000_000 }, { fiveHours: 3_000_000, week: 12_000_000 }]);
  });

  it("starts weeks on days 1, 8, 15, 22 and 29 of the billing period and ends the last with the period", () => {
    expect(week("2026-01-10 00:00:00", "2027-03-12T00:00:00Z")).toEqual(["2027-03-10", "2027-03-17"]);
    expect(week("2026-01-10 00:00:00", "2027-04-08T00:00:00Z")).toEqual(["2027-04-07", "2027-04-10"]);
    // A billing date after today's day of the month counts from last month's.
    expect(week("2026-01-20T00:00:00Z", "2027-03-05T00:00:00Z")).toEqual(["2027-02-27", "2027-03-06"]);
    // The 31st falls on a short month's last day.
    expect(week("2026-01-31T00:00:00Z", "2027-02-28T12:00:00Z")).toEqual(["2027-02-28", "2027-03-07"]);
  });

  it("never gives more than five weeks in a billing period, whatever day it starts", () => {
    for (let anchorDay = 1; anchorDay <= 31; anchorDay++) {
      const anchor = `2026-01-${String(anchorDay).padStart(2, "0")}T00:00:00Z`;
      const starts = new Map<string, Set<number>>();
      for (let time = day("2027-01-01"); time < day("2029-01-01"); time += 86_400_000) {
        const { start } = usageWeek(anchor, time);
        const date = new Date(time);
        const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        const period = date.getUTCDate() >= Math.min(anchorDay, last) ? date.getUTCFullYear() * 12 + date.getUTCMonth() : date.getUTCFullYear() * 12 + date.getUTCMonth() - 1;
        starts.set(String(period), (starts.get(String(period)) ?? new Set()).add(start));
      }
      expect(Math.max(...[...starts.values()].map(set => set.size))).toBeLessThanOrEqual(5);
    }
  });
});
