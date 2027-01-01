// Approval emails for people who signed up in the app. The platform owner lookup finds none of them, so a bot waited
// while its person was away. A request is queued with ids only; if it still waits a few minutes later, the one person
// who can answer it gets one email for everything waiting, with links that open the app (which asks them to sign in).
// Nothing is approved from the email, and it says nothing about what was asked.
import { upgradeInternalRequest } from "@naelao/http";
import { generateTraceId, withTrace } from "@naelao/tracing";
import { VERIFIED_MEMBER_EMAIL_SQL } from "@naelao/types";

export const APPROVAL_EMAIL_DELAY_MS = 5 * 60_000;
const GIVE_UP_MS = 24 * 60 * 60_000;

export interface ApprovalEmailEnv {
  PLATFORM_DB?: D1Database | undefined; NOTIFICATIONS_WORKER?: Fetcher | undefined; PLATFORM_SECRET: string; PRODUCT_SHELL_URL?: string | undefined;
}
interface Queued { approval_id: string; user_id: string; tenant_id: string; space_id: string; queued_at: number }

/** The named approver, else the Space's owner: one person. Nothing is queued unless they signed up in the app and proved their address. */
export async function queueApprovalEmail(env: ApprovalEmailEnv, input: { tenantId: string; spaceId: string; approvalId: string; approverUserId?: string | undefined }, now = Date.now()): Promise<void> {
  const db = env.PLATFORM_DB;
  if (!db || !input.tenantId) return;
  try {
    const userId = input.approverUserId ?? (await db.prepare(`SELECT m.end_user_id FROM space_members m JOIN spaces s ON s.id=m.space_id AND s.tenant_id=m.tenant_id
      WHERE m.space_id=? AND m.tenant_id=? AND m.role='owner' AND m.suspended_at IS NULL ORDER BY m.end_user_id=s.created_by DESC LIMIT 1`)
      .bind(input.spaceId, input.tenantId).first<{ end_user_id: string }>())?.end_user_id;
    if (!userId || !await db.prepare(VERIFIED_MEMBER_EMAIL_SQL).bind(input.spaceId, input.tenantId, userId).first()) return;
    await db.prepare("INSERT OR IGNORE INTO approval_email_queue (approval_id,user_id,tenant_id,space_id,queued_at) VALUES (?,?,?,?,?)")
      .bind(input.approvalId, userId, input.tenantId, input.spaceId, now).run();
  } catch {
    // Best effort: a missing email must never fail the approval itself.
  }
}

/** Sends what has waited long enough. `waiting` answers whether an approval is still open (it may throw: then later). */
export async function sendDueApprovalEmails(env: ApprovalEmailEnv, waiting: (spaceId: string, approvalId: string) => Promise<boolean>, now = Date.now()): Promise<number> {
  const db = env.PLATFORM_DB, base = env.PRODUCT_SHELL_URL?.replace(/\/+$/, "");
  if (!db || !env.NOTIFICATIONS_WORKER || !base) return 0;
  await db.prepare("DELETE FROM approval_email_queue WHERE queued_at < ?").bind(now - GIVE_UP_MS).run();
  const due = (await db.prepare("SELECT approval_id,user_id,tenant_id,space_id,queued_at FROM approval_email_queue WHERE sent_at IS NULL AND queued_at <= ? ORDER BY queued_at LIMIT 200")
    .bind(now - APPROVAL_EMAIL_DELAY_MS).all<Queued>()).results ?? [];
  const people = new Map<string, Array<Queued & { email: string }>>();
  for (const row of due) {
    const forget = () => db.prepare("DELETE FROM approval_email_queue WHERE approval_id=? AND user_id=? AND tenant_id=?").bind(row.approval_id, row.user_id, row.tenant_id).run();
    try {
      if (!await waiting(row.space_id, row.approval_id)) { await forget(); continue; }
      // Asked again now: they may have left the Space, been suspended or changed their address since.
      const email = (await db.prepare(VERIFIED_MEMBER_EMAIL_SQL).bind(row.space_id, row.tenant_id, row.user_id).first<{ email: string }>())?.email;
      if (!email) { await forget(); continue; }
      const key = `${row.tenant_id}:${row.user_id}`;
      people.set(key, [...(people.get(key) ?? []), { ...row, email }]);
    } catch {
      // Unknown is not "waiting": the row stays for the next round.
    }
  }
  let sent = 0;
  for (const rows of people.values()) {
    const claimed: typeof rows = [];
    for (const row of rows) {
      const claim = await db.prepare("UPDATE approval_email_queue SET sent_at=? WHERE approval_id=? AND user_id=? AND tenant_id=? AND sent_at IS NULL")
        .bind(now, row.approval_id, row.user_id, row.tenant_id).run();
      if (claim.meta.changes === 1) claimed.push(row);
    }
    const first = claimed[0];
    if (!first) continue;
    const links = claimed.map((row) => `${base}/approvals/${encodeURIComponent(row.approval_id)}`).join("\n");
    const response = await withTrace(env.NOTIFICATIONS_WORKER, { traceId: generateTraceId() }).fetch(await upgradeInternalRequest(new Request("http://notifications-worker/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": first.tenant_id },
      // The catalogue kind and user id make the person's own switch and quiet hours apply.
      body: JSON.stringify({ channel: "email", kind: "approval_requested", user_id: first.user_id, space_id: first.space_id, to: first.email,
        subject: `Waiting for your OK: ${claimed.length}`,
        body: `Your bot is waiting for you. Sign in to review:\n${links}\n\nTo stop these emails, open Settings, then Alerts.`,
        notification_id: `approval-email:${first.approval_id}:${first.user_id}` }),
    }), env.PLATFORM_SECRET)).catch(() => null);
    // A worker that was down sends nothing; put these back. Every other answer (sent, held, switched off, refused) is final.
    if (!response || response.status === 503) {
      for (const row of claimed) await db.prepare("UPDATE approval_email_queue SET sent_at=NULL WHERE approval_id=? AND user_id=? AND tenant_id=?").bind(row.approval_id, row.user_id, row.tenant_id).run();
    } else if (response.ok) sent++;
  }
  return sent;
}
