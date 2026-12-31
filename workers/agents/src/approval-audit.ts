// 11.G12: who decided an approval, in the audit log. Called by the approve, reject and answer routes once the
// decision has been accepted. Metadata only: never the tool input or the answer.
export async function recordApprovalDecision(db: D1Database, input: {
  tenantId: string; spaceId: string; approvalId: string; actorId: string; decision: "approved" | "rejected" | "answered";
}): Promise<void> {
  try {
    await db.prepare(
      `INSERT OR IGNORE INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
       VALUES (?,?,?,'user',?,'approval',?,?,?)`,
    ).bind(`approval-${input.approvalId}-${input.decision}`, input.tenantId, input.actorId, `approval_${input.decision}`,
      input.approvalId, JSON.stringify({ space_id: input.spaceId }), new Date().toISOString()).run();
  } catch {
    console.warn("approval_audit_failed", input.approvalId);
  }
}
