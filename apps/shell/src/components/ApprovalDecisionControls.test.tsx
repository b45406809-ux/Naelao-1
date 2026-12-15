import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApprovalDecisionControls } from "./ApprovalDecisionControls";

const approval = {
  id: "request-1",
  run_id: "run-1",
  session_id: "session-1",
  tool_name: "AskUser",
  tool_input: "{}",
  action_description: "Waiting for a decision",
  status: "pending" as const,
  reject_reason: null,
  created_at: "2026-12-03T00:00:00.000Z",
  expires_at: 1_800_000_000_000,
  kind: "question" as const,
  space_id: "space-1",
  space_name: "QA Space",
};

describe("ApprovalDecisionControls", () => {
  it("never renders decision controls for AskUser questions", () => {
    const markup = renderToStaticMarkup(<ApprovalDecisionControls approval={approval} busy={false} onApprove={vi.fn()} onAlwaysApprove={vi.fn()} onDecline={vi.fn()} />);
    expect(markup).not.toContain("Approve");
    expect(markup).not.toContain("Always approve");
    expect(markup).not.toContain("Decline");
  });

  it("keeps decision controls for gated tool approvals", () => {
    const markup = renderToStaticMarkup(<ApprovalDecisionControls approval={{ ...approval, kind: "approval" }} busy={false} onApprove={vi.fn()} onAlwaysApprove={vi.fn()} onDecline={vi.fn()} />);
    expect(markup).toContain("Approve");
    expect(markup).toContain("Always approve");
    expect(markup).toContain("Decline");
  });
});
