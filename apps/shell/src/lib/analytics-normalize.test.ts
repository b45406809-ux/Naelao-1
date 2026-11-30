import { describe, expect, it } from "vitest";
import { normalizeSpaceAnalytics } from "./analytics-normalize";

describe("normalizeSpaceAnalytics", () => {
  it("fills every section from an empty or partial response", () => {
    for (const raw of [undefined, null, {}, { window_days: 30, runs: { total: 2 } }]) {
      const data = normalizeSpaceAnalytics(raw);
      expect(data.autonomy.completion_without_approval_rate).toBeNull();
      expect(data.reliability.avg_completion_duration_ms).toBeNull();
      expect(data.by_agent).toEqual([]);
      expect(data.daily).toEqual([]);
      expect(data.heartbeats.by_trigger).toEqual([]);
      expect(data.structure).toEqual({ projects: 0, threads: 0 });
    }
    expect(normalizeSpaceAnalytics({ window_days: 30, runs: { total: 2 } }).runs.total).toBe(2);
  });
  it("preserves full responses", () => {
    const data = normalizeSpaceAnalytics({ autonomy: { completion_without_approval_rate: 0.5, completed_with_approval: 1, completed_without_approval: 1 }, daily: [{ day: "d", credits: 1, runs: 1 }] });
    expect(data.autonomy.completion_without_approval_rate).toBe(0.5);
    expect(data.daily).toHaveLength(1);
  });
});
