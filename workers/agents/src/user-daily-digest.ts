// Per-user daily digest (Activity page "Daily digest"). Opt-in per (Space, user) in D1
// notification_preferences (migration 0317), sent once per local day at or after the user's chosen
// local time. Composed only from the Space's real activity feed (SpaceDO notifications visible to
// that user): what got done, what waits on you, what failed. Delivered as an in-app activity item
// addressed to that user; with the "email" channel also mailed to the member's verified address,
// with a one-click unsubscribe. WhatsApp delivery is not offered.
//
// Scheduling rides the hourly agent-tick cron: enqueueUserDailyDigests adds one queue message per
// due user, and handleUserDailyDigest re-checks, claims the local day in D1, then records the item.
import { errorLabel } from "@naelao/http";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import {
  alertKindForActivity,
  isDigestDue,
  notificationPreferencesFromRow,
  type NotificationPreferencesRow,
  VERIFIED_MEMBER_EMAIL_SQL,
} from "@naelao/types";
import { traced } from "@naelao/tracing";

export interface DigestNotification {
  id: string;
  kind: string;
  title: string;
  severity?: string | null;
  status?: string | null;
  created_at: string;
}

export interface ComposedDigest {
  title: string;
  body: string;
  done: number;
  waiting: number;
  problems: number;
}

export const USER_DIGEST_KIND = "daily_digest";
const DONE_PATTERN = /complet|finish|done|succe|passed|ready|resolved/i;

function parseTime(value: string): number | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : undefined;
}

function list(items: DigestNotification[], max = 3): string[] {
  const lines = items.slice(0, max).map((n) => `- ${n.title.slice(0, 140)}`);
  if (items.length > max) lines.push(`- and ${items.length - max} more`);
  return lines;
}

/** Pure: build the digest from the user's visible activity. Done and problems count the last 24 h;
 *  "waits on you" counts every unread decision still open. Null when there is nothing to report. */
export function composeUserDailyDigest(items: DigestNotification[], now: number): ComposedDigest | null {
  const since = now - 24 * 60 * 60 * 1000;
  // Status incidents are in-app only, and a digest can be mailed.
  const real = items.filter((n) => n.kind !== USER_DIGEST_KIND && n.kind !== "status_incident");
  const recent = real.filter((n) => {
    const at = parseTime(n.created_at);
    return at !== undefined && at >= since && at <= now;
  });
  const waiting = real.filter((n) => n.status === "unread" && alertKindForActivity(n.kind, n.severity) === "decision");
  const problems = recent.filter((n) => alertKindForActivity(n.kind, n.severity) === "failure");
  const done = recent.filter((n) => !problems.includes(n) && alertKindForActivity(n.kind, n.severity) !== "decision" && DONE_PATTERN.test(n.kind));
  if (done.length + waiting.length + problems.length === 0) return null;
  const lines: string[] = [];
  lines.push(`Got done (last 24 hours): ${done.length}`, ...list(done));
  lines.push("", `Waiting on you: ${waiting.length}`, ...list(waiting));
  if (problems.length) lines.push("", `Problems (last 24 hours): ${problems.length}`, ...list(problems));
  const parts = [`${done.length} done`, `${waiting.length} waiting on you`];
  if (problems.length) parts.push(`${problems.length} ${problems.length === 1 ? "problem" : "problems"}`);
  return { title: `Daily digest: ${parts.join(", ")}`, body: lines.join("\n"), done: done.length, waiting: waiting.length, problems: problems.length };
}

export interface UserDigestEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  SPACES_WORKER?: Fetcher;
  NOTIFICATIONS_WORKER?: Fetcher;
}

export interface UserDigestMessage {
  kind: "user_daily_digest";
  spaceId: string;
  tenantId: string;
  userId: string;
  localDate: string;
  request_id?: string;
}

type DigestRow = NotificationPreferencesRow & { space_id: string; user_id: string; tenant_id: string; digest_last_local_date: string | null };

const SELECT_ROW = `np.space_id, np.user_id, np.tenant_id, np.alert_decision, np.alert_failure, np.alert_sign_in,
  np.alert_credits, np.alert_routine, np.quiet_enabled, np.quiet_start, np.quiet_end, np.timezone, np.digest_enabled,
  np.digest_time, np.digest_channel, np.digest_last_local_date`;

/** Enumerate opted-in users whose digest is due now (bounded pages, same discipline as the other rosters). */
export async function enqueueUserDailyDigests(env: UserDigestEnv, now = Date.now(), pageSize = 500): Promise<UserDigestMessage[]> {
  const out: UserDigestMessage[] = [];
  let cursorSpace = "", cursorUser = "";
  for (;;) {
    const { results } = await env.PLATFORM_DB.prepare(
      `SELECT ${SELECT_ROW}
         FROM notification_preferences np
         JOIN spaces s ON s.id = np.space_id AND s.tenant_id = np.tenant_id AND s.status = 'active'
        WHERE np.digest_enabled = 1 AND (np.space_id > ? OR (np.space_id = ? AND np.user_id > ?))
        ORDER BY np.space_id, np.user_id
        LIMIT ?`,
    ).bind(cursorSpace, cursorSpace, cursorUser, pageSize).all<DigestRow>();
    for (const row of results) {
      const due = isDigestDue(notificationPreferencesFromRow(row), row.digest_last_local_date, now);
      if (due.due) out.push({ kind: "user_daily_digest", spaceId: row.space_id, tenantId: row.tenant_id, userId: row.user_id, localDate: due.localDate });
    }
    if (results.length < pageSize) break;
    const last = results[results.length - 1]!;
    cursorSpace = last.space_id;
    cursorUser = last.user_id;
  }
  return out;
}

export type UserDigestOutcome = "not_due" | "claimed_elsewhere" | "nothing_to_report" | "recorded" | "unavailable";

/** Queue consumer for one user's digest. Idempotent per local day via a conditional D1 claim. */
export async function handleUserDailyDigest(env: UserDigestEnv, msg: UserDigestMessage, now = Date.now()): Promise<UserDigestOutcome> {
  if (!env.SPACES_WORKER) return "unavailable";
  const row = await env.PLATFORM_DB.prepare(
    `SELECT ${SELECT_ROW}
       FROM notification_preferences np
       JOIN spaces s ON s.id = np.space_id AND s.tenant_id = np.tenant_id AND s.status = 'active'
      WHERE np.space_id = ? AND np.user_id = ? AND np.tenant_id = ?`,
  ).bind(msg.spaceId, msg.userId, msg.tenantId).first<DigestRow>();
  if (!row) return "not_due";
  const due = isDigestDue(notificationPreferencesFromRow(row), row.digest_last_local_date, now);
  if (!due.due || due.localDate !== msg.localDate) return "not_due";

  const headers = {
    "content-type": "application/json",
    "x-naelao-tenant-id": msg.tenantId,
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, msg.tenantId),
    ...(msg.request_id ? { "x-request-id": msg.request_id } : {}),
  };
  const query = new URLSearchParams({ viewer_user_id: msg.userId, limit: "200" });
  const listed = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
    `http://spaces-worker/internal/spaces/${encodeURIComponent(msg.spaceId)}/notifications?${query}`, { headers },
  ), env.PLATFORM_SECRET));
  // A failed read must not claim the day: the next hourly tick retries.
  if (!listed.ok) return "unavailable";
  const { data } = await readBoundedResponseJson<{ data?: DigestNotification[] }>(listed, 2 * 1024 * 1024);
  const digest = composeUserDailyDigest(data ?? [], now);

  const previous = row.digest_last_local_date;
  const claim = await env.PLATFORM_DB.prepare(
    `UPDATE notification_preferences SET digest_last_local_date = ?
      WHERE space_id = ? AND user_id = ? AND tenant_id = ? AND digest_enabled = 1
        AND (digest_last_local_date IS NULL OR digest_last_local_date != ?)`,
  ).bind(msg.localDate, msg.spaceId, msg.userId, msg.tenantId, msg.localDate).run();
  if (!claim.meta.changes) return "claimed_elsewhere";
  if (!digest) return "nothing_to_report";

  const created = await traced(env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(
    `http://spaces-worker/internal/spaces/${encodeURIComponent(msg.spaceId)}/notifications`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        space_id: msg.spaceId, kind: USER_DIGEST_KIND, title: digest.title, body: digest.body,
        severity: "info", recipient_user_id: msg.userId,
      }),
    },
  ), env.PLATFORM_SECRET)).catch(() => null);
  if (!created?.ok) {
    // Release the claim so the next hourly tick can retry today's digest.
    await env.PLATFORM_DB.prepare(
      `UPDATE notification_preferences SET digest_last_local_date = ?
        WHERE space_id = ? AND user_id = ? AND tenant_id = ? AND digest_last_local_date = ?`,
    ).bind(previous, msg.spaceId, msg.userId, msg.tenantId, msg.localDate).run();
    return "unavailable";
  }
  if (row.digest_channel === "email") await emailDigest(env, msg, headers, digest);
  return "recorded";
}

/** Best effort: the Activity item is already recorded, so a failed send never repeats it. */
async function emailDigest(env: UserDigestEnv, msg: UserDigestMessage, headers: Record<string, string>, digest: ComposedDigest): Promise<void> {
  try {
    const recipient = await env.PLATFORM_DB.prepare(VERIFIED_MEMBER_EMAIL_SQL)
      .bind(msg.spaceId, msg.tenantId, msg.userId).first<{ email: string }>();
    if (!recipient?.email || !env.NOTIFICATIONS_WORKER) return;
    const sent = await traced(env.NOTIFICATIONS_WORKER).fetch(await upgradeInternalRequest(new Request("http://notifications-worker/internal/notify", {
      method: "POST",
      headers,
      body: JSON.stringify({
        channel: "email", space_id: msg.spaceId, user_id: msg.userId, to: recipient.email,
        subject: digest.title.replace(/^Daily digest/, "Your daily digest"), // Activity titles are not trusted, so they are escaped before they become mail HTML.
        body: digest.body, html: digest.body.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\n/g, "<br>"),
        unsubscribe: "daily_digest", notification_id: `user-digest:${msg.spaceId}:${msg.userId}:${msg.localDate}`,
      }),
    }), env.PLATFORM_SECRET));
    if (!sent.ok) console.warn(JSON.stringify({ event: "digest_email_not_sent", space_id: msg.spaceId, status: sent.status }));
  } catch (error) {
    console.warn(JSON.stringify({ event: "digest_email_not_sent", space_id: msg.spaceId, error: errorLabel(error) }));
  }
}
