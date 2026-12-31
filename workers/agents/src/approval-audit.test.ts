// 11.G12: the audit log names who decided an approval.
import { describe, expect, it, vi } from "vitest";
import { recordApprovalDecision } from "./approval-audit.js";

describe("approval decision audit", () => {
  it("writes the approver, the Space and the decision", async () => {
    const bound: unknown[][] = [];
    const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ run: async () => { bound.push([sql, ...values]); } }) }) };
    await recordApprovalDecision(db as never, { tenantId: "t1", spaceId: "s1", approvalId: "a1", actorId: "alex", decision: "approved" });
    expect(bound[0]![0]).toContain("INSERT OR IGNORE INTO audit_log");
    expect(bound[0]).toEqual(expect.arrayContaining(["approval-a1-approved", "t1", "alex", "approval_approved", "a1", JSON.stringify({ space_id: "s1" })]));
  });

  it("never fails the decision when the write fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(recordApprovalDecision({ prepare: () => { throw new Error("down"); } } as never,
      { tenantId: "t1", spaceId: "s1", approvalId: "a1", actorId: "alex", decision: "rejected" })).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
