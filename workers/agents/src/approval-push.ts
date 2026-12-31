// D22.W12 / 11.G6: a browser push when an approval or a bot's question waits. It goes alongside the in-app item and
// the mobile/email notices, and never fails the approval flow.
import { generateTraceId, withTrace } from "@naelao/tracing";
import { upgradeInternalRequest } from "@naelao/http";

export interface ApprovalPushEnv { PLATFORM_DB?: D1Database | undefined; NOTIFICATIONS_WORKER?: Fetcher | undefined; PLATFORM_SECRET: string }

export async function pushApproval(env: ApprovalPushEnv, input: { tenantId: string; spaceId: string; approvalId: string; title: string; body: string; recipientUserId?: string | undefined }): Promise<void> {
  if (!env.NOTIFICATIONS_WORKER || !env.PLATFORM_DB || !input.tenantId) return;
  let userIds: string[];
  try {
    // A guest action is decided by the bot's owner only; otherwise the Space's owner and admins.
    userIds = input.recipientUserId ? [input.recipientUserId] : (await env.PLATFORM_DB.prepare(`SELECT created_by AS user_id FROM spaces
      WHERE id = ?1 AND tenant_id = ?2 AND created_by IS NOT NULL
      UNION SELECT end_user_id FROM space_members
      WHERE space_id = ?1 AND tenant_id = ?2 AND role IN ('owner','admin') AND suspended_at IS NULL LIMIT 20`)
      .bind(input.spaceId, input.tenantId).all<{ user_id: string }>()).results.map((row) => row.user_id);
  } catch {
    return;
  }
  for (const userId of userIds) {
    try {
      await withTrace(env.NOTIFICATIONS_WORKER, { traceId: generateTraceId() }).fetch(await upgradeInternalRequest(new Request("http://notifications-worker/internal/notify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId },
        body: JSON.stringify({ channel: "web_push", space_id: input.spaceId, user_id: userId, alert_kind: "decision",
          subject: input.title.slice(0, 120), message: input.body.slice(0, 500), notification_id: `approval:${input.approvalId}:${userId}:web_push` }),
      }), env.PLATFORM_SECRET));
    } catch {
      /* one unreachable recipient must not stop the others */
    }
  }
}
