import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { mintInternalToken, verifyInternalRequest } from "@naelao/http";
import { registerNotificationKindRoutes, registerNotificationPreferenceRoutes, type NotificationPreferenceRoutesEnv } from "./notification-preferences.js";

function fixture() {
  const rows = new Map<string, Record<string, unknown>>();
  const members = new Set(["space-a:user-a", "space-a:user-b"]);
  const verified = new Set(["user-b"]);
  const PLATFORM_DB = {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async first() {
              if (sql.startsWith("SELECT p.email FROM space_members")) return verified.has(String(v[2])) ? { email: "b@example.com" } : null;
              if (sql.includes("JOIN space_members sm")) return members.has(`${v[0]}:${v[3]}`) ? { role: "member" } : null;
              if (sql.includes("FROM spaces WHERE id = ? AND tenant_id = ?")) return v[0] === "space-a" && v[1] === "tenant-a" ? { id: "space-a" } : null;
              if (sql.includes("FROM notification_preferences")) return rows.get(`${v[0]}:${v[1]}`) ?? null;
              return null;
            },
            async run() {
              if (sql.startsWith("INSERT INTO notification_preferences")) {
                const keys = ["space_id", "user_id", "tenant_id", "alert_decision", "alert_failure", "alert_sign_in", "alert_credits",
                  "alert_routine", "quiet_enabled", "quiet_start", "quiet_end", "timezone", "digest_enabled", "digest_time", "digest_channel", "updated_at"];
                rows.set(`${v[0]}:${v[1]}`, Object.fromEntries(keys.map((k, i) => [k, v[i]])));
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  const app = new Hono<{ Bindings: NotificationPreferenceRoutesEnv }>();
  registerNotificationPreferenceRoutes(app);
  const env = { PLATFORM_DB, PLATFORM_SECRET: "secret" };
  const call = async (method: string, user: string, body?: unknown, space = "space-a") => app.fetch(new Request(`http://spaces/spaces/${space}/notification-preferences`, {
    method,
    headers: {
      "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": user,
      "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  return { call, rows };
}

describe("notification preference routes", () => {
  it("returns the defaults before anything is saved", async () => {
    const { call } = fixture();
    const res = await call("GET", "user-a");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      stored: false, digest_channels: ["in_app", "email"],
      preferences: { alerts: { decision: true, failure: true, sign_in: true, credits: true, routine: true }, quiet_hours: { enabled: false }, digest: { enabled: false } },
    });
  });

  it("saves a partial update for the caller only", async () => {
    const { call, rows } = fixture();
    const put = await call("PUT", "user-a", { alerts: { routine: false }, quiet_hours: { enabled: true, start: "23:00", end: "06:30" }, timezone: "Europe/Paris" });
    expect(put.status).toBe(200);
    expect(rows.get("space-a:user-a")).toMatchObject({ tenant_id: "tenant-a", alert_routine: 0, alert_decision: 1, quiet_enabled: 1, quiet_start: "23:00", timezone: "Europe/Paris" });
    const mine = await (await call("GET", "user-a")).json() as { stored: boolean; preferences: { alerts: { routine: boolean } } };
    expect(mine.stored).toBe(true);
    expect(mine.preferences.alerts.routine).toBe(false);
    const theirs = await (await call("GET", "user-b")).json() as { stored: boolean; preferences: { alerts: { routine: boolean } } };
    expect(theirs.stored).toBe(false);
    expect(theirs.preferences.alerts.routine).toBe(true);
  });

  it("rejects invalid input and non-members", async () => {
    const { call, rows } = fixture();
    const unverified = await call("PUT", "user-a", { digest: { channel: "email" } });
    expect(unverified.status).toBe(400);
    expect(await unverified.json()).toMatchObject({ message: "digest_email_unverified" });
    expect((await call("PUT", "user-b", { digest: { channel: "email" } })).status).toBe(200);
    rows.delete("space-a:user-b");
    expect((await call("PUT", "user-a", { timezone: "Not/AZone" })).status).toBe(400);
    expect((await call("GET", "stranger")).status).toBe(403);
    expect((await call("PUT", "stranger", { alerts: { decision: false } })).status).toBe(403);
    expect(rows.size).toBe(0);
  });
});

describe("notification kind routes", () => {
  function kinds(role: "member" | "admin") {
    const sent: Array<{ method: string; path: string; body: string }> = [];
    const PLATFORM_DB = { prepare: (sql: string) => ({ bind: (...v: unknown[]) => ({ first: async () => {
      if (sql.includes("JOIN space_members sm")) return { role };
      if (sql.includes("FROM spaces WHERE id = ? AND tenant_id = ?")) return v[0] === "space-a" ? { id: "space-a" } : null;
      return null;
    } }) }) } as unknown as D1Database;
    const NOTIFICATIONS_WORKER = { fetch: async (request: Request) => {
      // The notifications worker refuses an unsigned call, so the stub does too.
      if (!(await verifyInternalRequest(request, "tenant-a", "secret"))) return new Response(null, { status: 403 });
      sent.push({ method: request.method, path: new URL(request.url).pathname, body: await request.text() });
      return Response.json({ ok: true });
    } } as unknown as Fetcher;
    const app = new Hono<{ Bindings: NotificationPreferenceRoutesEnv }>();
    registerNotificationKindRoutes(app);
    const call = async (method: string, path: string, body?: unknown) => app.fetch(new Request(`http://spaces/spaces/space-a/${path}`, {
      method,
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a",
        "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a") },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { PLATFORM_DB, PLATFORM_SECRET: "secret", NOTIFICATIONS_WORKER });
    return { call, sent };
  }

  it("writes a person's choice under their own id, never one named in the request", async () => {
    const { call, sent } = kinds("member");
    expect((await call("PUT", "notification-kinds", { kind: "approval_requested", channels: ["in_app"], user_id: "user-b" })).status).toBe(200);
    expect(sent).toEqual([{ method: "PUT", path: "/internal/preferences/user/user-a/approval_requested", body: JSON.stringify({ channels: ["in_app"] }) }]);
  });

  it("lets only an admin change the Space defaults", async () => {
    const member = kinds("member");
    expect((await member.call("PUT", "notification-defaults", { kind: "run_failed", channels: ["in_app"] })).status).toBe(403);
    expect(member.sent).toEqual([]);
    const admin = kinds("admin");
    expect((await admin.call("PUT", "notification-defaults", { kind: "run_failed", channels: ["in_app"] })).status).toBe(200);
    expect(admin.sent[0]?.path).toBe("/internal/preferences/space/space-a/run_failed");
  });
});
