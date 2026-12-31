// GET/PUT /spaces/:spaceId/notification-preferences — the caller's own notification preferences in
// one Space (Activity page switches, quiet hours, daily digest). Membership is checked by
// requireSpaceMembership (member for both methods); the row is keyed by the authenticated caller's
// user id, so nobody can read or change another person's preferences. Same route shape as the
// existing /spaces/:spaceId/push-notifications route.
import { readBoundedRequestText, requireInternalHmac, RequestBodyTooLargeError, signInternalRequest } from "@naelao/http";
import {
  DIGEST_CHANNELS,
  notificationPreferencesFromRow,
  validateNotificationPreferences,
  VERIFIED_MEMBER_EMAIL_SQL,
  type NotificationPreferences,
  type NotificationPreferencesRow,
} from "@naelao/types";
import { traceparentFor, withTrace } from "@naelao/tracing";
import type { Context, Hono } from "hono";
import { requireSpaceMembership } from "../space-auth.js";

export interface NotificationPreferenceRoutesEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  NOTIFICATIONS_WORKER?: Fetcher;
}

const PATH = "/spaces/:spaceId/notification-preferences";
const SELECT_COLUMNS = `alert_decision, alert_failure, alert_sign_in, alert_credits, alert_routine, alert_mention,
  quiet_enabled, quiet_start, quiet_end, timezone, digest_enabled, digest_time, digest_channel`;

export async function readNotificationPreferences(db: D1Database, spaceId: string, userId: string): Promise<{ preferences: NotificationPreferences; stored: boolean }> {
  const row = await db.prepare(`SELECT ${SELECT_COLUMNS} FROM notification_preferences WHERE space_id = ? AND user_id = ?`)
    .bind(spaceId, userId).first<NotificationPreferencesRow>();
  return { preferences: notificationPreferencesFromRow(row), stored: !!row };
}

export async function writeNotificationPreferences(db: D1Database, scope: { tenantId: string; spaceId: string; userId: string }, prefs: NotificationPreferences, now = Date.now()): Promise<void> {
  const b = (value: boolean) => (value ? 1 : 0);
  await db.prepare(
    `INSERT INTO notification_preferences (space_id, user_id, tenant_id, alert_decision, alert_failure, alert_sign_in,
       alert_credits, alert_routine, quiet_enabled, quiet_start, quiet_end, timezone, digest_enabled, digest_time,
       digest_channel, updated_at, alert_mention)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(space_id, user_id) DO UPDATE SET
       alert_decision = excluded.alert_decision, alert_failure = excluded.alert_failure,
       alert_sign_in = excluded.alert_sign_in, alert_credits = excluded.alert_credits,
       alert_routine = excluded.alert_routine, quiet_enabled = excluded.quiet_enabled,
       quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, timezone = excluded.timezone,
       digest_enabled = excluded.digest_enabled, digest_time = excluded.digest_time,
       digest_channel = excluded.digest_channel, updated_at = excluded.updated_at, alert_mention = excluded.alert_mention
     WHERE notification_preferences.tenant_id = excluded.tenant_id`,
  ).bind(
    scope.spaceId, scope.userId, scope.tenantId,
    b(prefs.alerts.decision), b(prefs.alerts.failure), b(prefs.alerts.sign_in), b(prefs.alerts.credits), b(prefs.alerts.routine),
    b(prefs.quiet_hours.enabled), prefs.quiet_hours.start, prefs.quiet_hours.end, prefs.timezone,
    b(prefs.digest.enabled), prefs.digest.time, prefs.digest.channel, now, b(prefs.alerts.mention !== false),
  ).run();
}

export function registerNotificationPreferenceRoutes<T extends NotificationPreferenceRoutesEnv>(app: Hono<{ Bindings: T }>): void {
  app.use(PATH, requireInternalHmac((c) => (c as unknown as { env: T }).env.PLATFORM_SECRET));
  app.use(PATH, requireSpaceMembership({ GET: "member", PUT: "member" }));

  const scope = async (c: Context<{ Bindings: T }>) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const userId = c.req.header("x-naelao-user-id") ?? "";
    if (!spaceId || !tenantId || !userId) return null;
    const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id = ? AND tenant_id = ? AND status = 'active'")
      .bind(spaceId, tenantId).first<{ id: string }>();
    return space ? { spaceId, tenantId, userId } : null;
  };
  const response = (preferences: NotificationPreferences, stored: boolean) => ({
    preferences, stored, digest_channels: [...DIGEST_CHANNELS],
  });

  app.get(PATH, async (c) => {
    try {
      const who = await scope(c);
      if (!who) return c.json({ error_code: "forbidden", message: "A signed-in member of this Space is required" }, 403);
      const { preferences, stored } = await readNotificationPreferences(c.env.PLATFORM_DB, who.spaceId, who.userId);
      return c.json(response(preferences, stored));
    } catch {
      return c.json({ error_code: "notification_preferences_unavailable" }, 503);
    }
  });

  app.put(PATH, async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await readBoundedRequestText(c.req.raw, 8 * 1024));
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
      return c.json({ error_code: "invalid_request_body" }, 400);
    }
    try {
      const who = await scope(c);
      if (!who) return c.json({ error_code: "forbidden", message: "A signed-in member of this Space is required" }, 403);
      const current = await readNotificationPreferences(c.env.PLATFORM_DB, who.spaceId, who.userId);
      const update = body && typeof body === "object" && !Array.isArray(body) && "preferences" in body
        ? (body as { preferences: unknown }).preferences
        : body;
      const result = validateNotificationPreferences(update, current.preferences);
      if (!result.ok) return c.json({ error_code: "invalid_preferences", message: result.error }, 400);
      // Choosing email needs a verified address, so nobody can have mail sent to someone else's.
      if (result.value.digest.channel === "email" && current.preferences.digest.channel !== "email"
        && !await c.env.PLATFORM_DB.prepare(VERIFIED_MEMBER_EMAIL_SQL).bind(who.spaceId, who.tenantId, who.userId).first()) {
        return c.json({ error_code: "invalid_preferences", message: "digest_email_unverified" }, 400);
      }
      await writeNotificationPreferences(c.env.PLATFORM_DB, who, result.value);
      return c.json(response(result.value, true));
    } catch {
      return c.json({ error_code: "notification_preferences_unavailable" }, 503);
    }
  });
}

// D18.M2.1: which channels each kind of notice uses. `notification-kinds` is the caller's own choice;
// `notification-defaults` is the Space's, which only an admin changes. A person's choice wins over the
// Space's, which wins over the built-in default. The notifications worker owns the table and checks
// the kind and channels; this only says whose row it is.
export function registerNotificationKindRoutes<T extends NotificationPreferenceRoutesEnv>(app: Hono<{ Bindings: T }>): void {
  for (const [path, scope, write] of [
    ["/spaces/:spaceId/notification-kinds", "user", "member"],
    ["/spaces/:spaceId/notification-defaults", "space", "admin"],
  ] as const) {
    app.use(path, requireInternalHmac((c) => (c as unknown as { env: T }).env.PLATFORM_SECRET));
    app.use(path, requireSpaceMembership({ GET: "member", PUT: write }));

    const forward = async (c: Context<{ Bindings: T }>, method: "GET" | "PUT", kind?: string, body?: string) => {
      const spaceId = c.req.param("spaceId") ?? "";
      const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
      const userId = c.req.header("x-naelao-user-id") ?? "";
      if (!spaceId || !tenantId || !userId) return c.json({ error_code: "forbidden", message: "A signed-in member of this Space is required" }, 403);
      const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id = ? AND tenant_id = ? AND status = 'active'")
        .bind(spaceId, tenantId).first<{ id: string }>();
      if (!space) return c.json({ error_code: "forbidden", message: "A signed-in member of this Space is required" }, 403);
      if (!c.env.NOTIFICATIONS_WORKER) return c.json({ error_code: "notification_preferences_unavailable" }, 503);
      const owner = encodeURIComponent(scope === "user" ? userId : spaceId);
      const url = `http://notifications-worker/internal/preferences/${scope}/${owner}${kind ? `/${encodeURIComponent(kind)}` : ""}`;
      try {
        const res = await withTrace(c.env.NOTIFICATIONS_WORKER, traceparentFor(c.req.raw.headers)).fetch(await signInternalRequest(new Request(url, {
          method, headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId }, ...(body === undefined ? {} : { body }),
        }), c.env.PLATFORM_SECRET));
        return new Response(res.body, { status: res.status, headers: { "content-type": "application/json" } });
      } catch {
        return c.json({ error_code: "notification_preferences_unavailable" }, 503);
      }
    };

    app.get(path, (c) => forward(c, "GET"));
    app.put(path, async (c) => {
      let body: { kind?: unknown; channels?: unknown; muted_until?: unknown };
      try {
        body = JSON.parse(await readBoundedRequestText(c.req.raw, 4096)) as typeof body;
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
        return c.json({ error_code: "invalid_request_body" }, 400);
      }
      if (typeof body?.kind !== "string" || !/^[a-z_]{1,64}$/.test(body.kind)) return c.json({ error_code: "unknown_notification_kind" }, 400);
      return forward(c, "PUT", body.kind, JSON.stringify({ channels: body.channels, muted_until: body.muted_until }));
    });
  }
}
