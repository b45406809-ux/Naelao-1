// D18.M2.4: the public one-click unsubscribe link. The signed token is the only authority, and only a POST changes
// anything, so a mail scanner that opens the link does nothing.
import { verifyUnsubscribeToken } from "@naelao/webhooks";

const page = (status: number, body: string) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Email settings</title><body style="font-family:system-ui;margin:3rem auto;max-width:28rem;padding:0 1rem">${body}`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });

export async function handleUnsubscribe(db: D1Database, secret: string, method: string, token: string): Promise<Response> {
  const scope = await verifyUnsubscribeToken(secret, token);
  // "member:<space>:<user>" stops one person's digest email; "space:<space>" stops the Space's.
  const [, memberSpace = "", memberId = ""] = /^member:([^:]+):(.+)$/.exec(scope?.userId ?? "") ?? [];
  const spaceId = scope?.userId.startsWith("space:") ? scope.userId.slice("space:".length) : "";
  if (!scope || (!spaceId && !memberSpace) || scope.kind !== "daily_digest") return page(400, "<p>This link is not valid.</p>");
  if (method !== "POST") return page(200, `<p>Stop the daily activity email?</p><form method="post"><button type="submit">Unsubscribe</button></form>`);
  if (memberSpace) {
    await db.prepare("UPDATE notification_preferences SET digest_channel = 'in_app' WHERE space_id = ? AND user_id = ? AND tenant_id = ?")
      .bind(memberSpace, memberId, scope.tenantId).run();
    return page(200, "<p>Done. You will not get the daily digest email again. It still appears in Activity.</p>");
  }
  await db.prepare(
    `UPDATE spaces SET config_json = json_set(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,
       '$.productConfig.notificationsConfig.dailyDigestEnabled', json('false')) WHERE id = ? AND tenant_id = ?`,
  ).bind(spaceId, scope.tenantId).run();
  return page(200, "<p>Done. You will not get the daily activity email again.</p>");
}
