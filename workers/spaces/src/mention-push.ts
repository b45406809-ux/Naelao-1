// D22.W12 / 11.G6: a browser push to the people a group-chat message @mentions. Best effort: it never fails the
// message write. The push names no message text; the notifications worker applies each person's switches.
import { generateTraceId, withTrace } from "@naelao/tracing";
import { upgradeInternalRequest } from "@naelao/http";

export interface MentionPushEnv { PLATFORM_DB: D1Database; NOTIFICATIONS_WORKER?: Fetcher; PLATFORM_SECRET: string }

export function mentionedUserIds(content: string, people: ReadonlyArray<{ userId: string; name: string }>): string[] {
  const text = content.toLowerCase();
  const sorted = people.filter((person) => person.name.trim()).sort((a, b) => b.name.length - a.name.length);
  const found = new Set<string>();
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    // An address such as bo@ann.com is not a mention.
    if (at > 0 && /[\p{L}\p{N}_]/u.test(text.charAt(at - 1))) continue;
    const match = sorted.find((person) => {
      const handle = `@${person.name.trim().toLowerCase()}`;
      return text.startsWith(handle, at) && !/[\p{L}\p{N}_]/u.test(text.charAt(at + handle.length));
    });
    if (match) found.add(match.userId);
  }
  return [...found];
}

export async function pushMentions(env: MentionPushEnv, input: { tenantId: string; spaceId: string; threadId: string; messageId: string; authorId: string | null; participantIds: readonly string[]; content: string }): Promise<void> {
  const others = input.participantIds.filter((id) => id !== input.authorId);
  if (!env.NOTIFICATIONS_WORKER || !others.length || !input.content.includes("@")) return;
  try {
    const { results } = await env.PLATFORM_DB.prepare(`SELECT p.end_user_id, p.display_name FROM spaces s
      JOIN product_end_users p ON p.product_space_id = s.product_id
      WHERE s.id = ? AND s.tenant_id = ? AND p.deleted_at IS NULL AND p.suspended_at IS NULL
        AND p.end_user_id IN (SELECT value FROM json_each(?))`)
      .bind(input.spaceId, input.tenantId, JSON.stringify(input.participantIds))
      .all<{ end_user_id: string; display_name: string | null }>();
    const people = results.map((row) => ({ userId: row.end_user_id, name: row.display_name ?? "" }));
    const author = people.find((person) => person.userId === input.authorId)?.name || "Someone";
    for (const userId of mentionedUserIds(input.content, people).filter((id) => others.includes(id))) {
      await withTrace(env.NOTIFICATIONS_WORKER, { traceId: generateTraceId() }).fetch(await upgradeInternalRequest(new Request("http://notifications-worker/internal/notify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId },
        body: JSON.stringify({ channel: "web_push", space_id: input.spaceId, user_id: userId, alert_kind: "mention",
          subject: `${author} mentioned you`.slice(0, 120), message: "Open the chat to read it.",
          notification_id: `mention:${input.threadId}:${input.messageId}:${userId}` }),
      }), env.PLATFORM_SECRET));
    }
  } catch (error) {
    console.warn("[spaces] mention push skipped:", error instanceof Error ? error.name : "UnknownError");
  }
}
