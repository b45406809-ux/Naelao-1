import { describe, expect, it } from "vitest";
import { requiresManualRunFailureAction } from "./run-failure-policy";

describe("requiresManualRunFailureAction", () => {
  it("does not automatically retry a known plan token-window denial", () => {
    expect(requiresManualRunFailureAction("plan_quota_exhausted")).toBe(true);
  });

  it("keeps bounded retries for self-clearing provider limits", () => {
    expect(requiresManualRunFailureAction("quota_exhausted")).toBe(false);
    expect(requiresManualRunFailureAction("rate_limited")).toBe(false);
  });

  it("keeps human-action failures manual", () => {
    for (const kind of ["budget_ceiling", "model_unavailable", "approval_pending", "user_cancelled"]) {
      expect(requiresManualRunFailureAction(kind)).toBe(true);
    }
  });
});
