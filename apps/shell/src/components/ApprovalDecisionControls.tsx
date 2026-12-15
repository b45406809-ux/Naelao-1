"use client";

import * as React from "react";
import { Button } from "@naelao/ui";
import type { PendingApprovalWithSpace } from "@/lib/api";

/** Only gated actions can be approved or added to the standing allow-list. AskUser records need answers. */
export function ApprovalDecisionControls({
  approval,
  busy,
  onApprove,
  onAlwaysApprove,
  onDecline,
}: {
  approval: PendingApprovalWithSpace;
  busy: boolean;
  onApprove: () => void;
  onAlwaysApprove: () => void;
  onDecline: () => void;
}) {
  if (approval.kind === "question") return null;

  return (
    <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
      <Button onClick={onApprove} disabled={busy}>{busy ? "Saving…" : "Approve"}</Button>
      <Button variant="secondary" onClick={onAlwaysApprove} disabled={busy}>Always approve</Button>
      <Button variant="secondary" onClick={onDecline} disabled={busy}>Decline</Button>
    </div>
  );
}
