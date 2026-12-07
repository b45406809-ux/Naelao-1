import { describe, expect, it } from "vitest";
import { approvalStatsWindowDays, median, summarizeApprovalDecisions } from "./approval-decision-stats";

describe("summarizeApprovalDecisions", () => {
  it("counts answers, keeps expiry apart from declines and takes the median answer time", () => {
    const stats = summarizeApprovalDecisions([
      { status: "approved", kind: "approval", created_at: "2026-12-01T10:00:00.000Z", resolved_at: "2026-12-01T10:01:00.000Z" },
      { status: "rejected", kind: "approval", created_at: "2026-12-01T10:00:00.000Z", resolved_at: "2026-12-01T10:05:00.000Z" },
      { status: "answered", kind: "question", created_at: "2026-12-01 10:00:00", resolved_at: "2026-12-01T10:03:00.000Z" },
      { status: "timeout", kind: "approval", created_at: "2026-12-01T10:00:00.000Z", resolved_at: "2026-12-02T10:00:00.000Z" },
      { status: "pending", kind: "approval", created_at: "2026-12-01T10:00:00.000Z", resolved_at: null },
      { status: "answered", kind: "app_tool", created_at: "2026-12-01T10:00:00.000Z", resolved_at: "2026-12-01T10:00:01.000Z" },
    ]);
    expect(stats).toEqual({ approved: 2, declined: 1, expired: 1, pending: 1, median_answer_ms: 180_000 });
  });

  it("has no median without answers", () => {
    expect(summarizeApprovalDecisions([]).median_answer_ms).toBeNull();
    expect(median([1, 4])).toBe(3);
  });

  it("maps windows", () => {
    expect(approvalStatsWindowDays("14d")).toBe(14);
    expect(approvalStatsWindowDays(null)).toBe(7);
  });
});
