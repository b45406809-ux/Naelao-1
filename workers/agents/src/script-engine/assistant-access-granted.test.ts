import { describe, expect, it } from "vitest";
import { withGranted } from "./assistant-access.js";

describe("actions already granted to a run", () => {
  it("are not asked about under either approval mode, and nothing else changes", () => {
    expect(withGranted({ approvalMode: "gate_listed", requiresApprovalFor: ["Write", "email.send"] }, ["Write"]).requiresApprovalFor).toEqual(["email.send"]);
    expect(withGranted({ approvalMode: "gate_unless_listed", requiresApprovalFor: ["memory.recall"] }, ["memory.remember"]).requiresApprovalFor)
      .toEqual(["memory.recall", "memory.remember"]);
    const plan = { approvalMode: "gate_listed" as const, requiresApprovalFor: ["Write"] };
    expect(withGranted(plan, [])).toBe(plan);
  });
});
