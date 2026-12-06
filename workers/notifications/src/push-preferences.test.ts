import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { queue, type NotificationsEnv } from "./index.js";
import { encryptSubscription } from "./web-push.js";
import { checkPushPreferences } from "./push-preferences.js";

const webPushMock = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ default: webPushMock }));

const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/test-token",
  expirationTime: null,
  keys: { p256dh: "p256dh-public-key", auth: "auth-secret" },
};

const baseRow = {
  alert_decision: 1, alert_failure: 1, alert_sign_in: 1, alert_credits: 1, alert_routine: 1,
  quiet_enabled: 0, quiet_start: "22:00", quiet_end: "07:00", timezone: "UTC",
  digest_enabled: 0, digest_time: "08:00", digest_channel: "in_app",
};

async function fixture(prefs: Record<string, unknown> | null | "throw") {
  const encrypted = await encryptSubscription(subscription, "platform-secret");
  const attempts: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            all: async () => ({ results: [{ endpoint_hash: "hash-1", encrypted_subscription: encrypted }] }),
            first: async () => {
              if (sql.includes("FROM orgs")) return { status: "active" };
              if (sql.includes("FROM notification_preferences")) {
                if (prefs === "throw") throw new Error("no such table: notification_preferences");
                return prefs;
              }
              if (sql.includes("FROM spaces")) return { id: args[0], config_json: "{}" };
              return null;
            },
            run: async () => {
              if (sql.includes("notification_delivery_attempts")) attempts.push([sql, ...args]);
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const env = {
    ENVIRONMENT: "test", RESEND_API_KEY: "test", WEBHOOK_SIGNING_SECRET: "secret", PLATFORM_SECRET: "platform-secret",
    WEB_PUSH_VAPID_PUBLIC_KEY: "public", WEB_PUSH_VAPID_PRIVATE_KEY: "private", PLATFORM_DB: db,
  } as unknown as NotificationsEnv;
  return { env, attempts, db: db as unknown as D1Database };
}

function notify(body: Record<string, unknown>) {
  return new Request("https://notifications/internal/notify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
    body: JSON.stringify({ channel: "web_push", space_id: "space-a", user_id: "user-a", subject: "s", body: "b", ...body }),
  });
}

describe("push preference gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    webPushMock.sendNotification.mockResolvedValue({ statusCode: 201 });
  });

  it("delivers with no stored preferences (defaults reproduce prior behaviour) and fails open on read errors", async () => {
    for (const prefs of [null, "throw"] as const) {
      const { db } = await fixture(prefs);
      expect(await checkPushPreferences(db, { spaceId: "space-a", userId: "user-a", alertKind: "routine", now: Date.parse("2026-01-15T23:00:00Z") }))
        .toEqual({ deliver: true, kind: "routine" });
    }
  });

  it("skips a queued push whose kind is switched off and records not_sent", async () => {
    const { env, attempts } = await fixture({ ...baseRow, alert_routine: 0 });
    const delivery = { body: { type: "web_push" as const, tenantId: "tenant-a", userId: "user-a", spaceId: "space-a", alertKind: "routine" }, ack: vi.fn(), retry: vi.fn() };
    await queue({ messages: [delivery] } as unknown as MessageBatch<never>, env);
    expect(webPushMock.sendNotification).not.toHaveBeenCalled();
    expect(delivery.ack).toHaveBeenCalledOnce();
    expect(JSON.stringify(attempts)).toContain("push_alert_disabled");
  });

  it("still pushes kinds that are switched on", async () => {
    const { env } = await fixture({ ...baseRow, alert_routine: 0 });
    const delivery = { body: { type: "web_push" as const, tenantId: "tenant-a", userId: "user-a", spaceId: "space-a", alertKind: "decision" }, ack: vi.fn(), retry: vi.fn() };
    await queue({ messages: [delivery] } as unknown as MessageBatch<never>, env);
    expect(webPushMock.sendNotification).toHaveBeenCalledOnce();
  });

  it("synchronous notify: quiet hours skip non-urgent pushes but let credits and failures through", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-15T23:30:00Z"));
    try {
      const quiet = { ...baseRow, quiet_enabled: 1 };
      const skipped = await fixture(quiet);
      const res = await worker.fetch!(notify({ notification_id: "assistant-event:e1" }), skipped.env, {} as ExecutionContext);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ delivered: false, outcome: "not_sent", reason: "push_quiet_hours" });
      expect(webPushMock.sendNotification).not.toHaveBeenCalled();

      const credits = await fixture(quiet);
      const ok = await worker.fetch!(notify({ notification_id: "managed-cost-alert:a1" }), credits.env, {} as ExecutionContext);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ delivered: true });

      const failure = await fixture(quiet);
      const ok2 = await worker.fetch!(notify({ notification_id: "x:f1", alert_kind: "failure" }), failure.env, {} as ExecutionContext);
      expect(ok2.status).toBe(200);
      expect(webPushMock.sendNotification).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
