// D18.8.2 / D18.8.3 wiring: /internal/notify refuses or defers a catalogue kind before any provider egress.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

type Rows = { prefs: Array<{ owner_id: string; channels_json: string; muted_until: string | null }>; quiet: Record<string, unknown> | null };

function fixture(rows: Rows) {
  const attempts: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            all: async () => ({ results: sql.includes("owner_id IN") ? rows.prefs : [] }),
            first: async () => {
              if (sql.includes("FROM orgs")) return { status: "active" };
              if (sql.includes("quiet_enabled")) return rows.quiet;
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
    ENVIRONMENT: "test", RESEND_API_KEY: "test", RESEND_API_URL: "https://resend.test", WEBHOOK_SIGNING_SECRET: "secret",
    PLATFORM_SECRET: "platform-secret", PLATFORM_DB: db,
  } as unknown as NotificationsEnv;
  return { env, attempts };
}

function notify(body: Record<string, unknown>) {
  return worker.fetch!(new Request("https://notifications/internal/notify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
    body: JSON.stringify({ channel: "email", space_id: "space-a", user_id: "user-a", kind: "run_failed",
      to: "qa-mail-sink@example.invalid", subject: "s", body: "b", notification_id: "n-1", ...body }),
  }), undefined as never, {} as ExecutionContext);
}

describe("D18 dispatch gate on /internal/notify", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("refuses an email the user has not chosen, before any provider call", async () => {
    const { env } = fixture({ prefs: [{ owner_id: "user-a", channels_json: '["in_app"]', muted_until: null }], quiet: null });
    const res = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ channel: "email", space_id: "space-a", user_id: "user-a", kind: "run_failed", to: "qa-mail-sink@example.invalid", subject: "s", body: "b", notification_id: "n-2" }),
    }), env, {} as ExecutionContext);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ delivered: false, outcome: "not_sent", reason: "channel_not_preferred" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("defers an email inside the user's quiet hours and returns the window end", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T23:30:00.000Z"));
    const { env } = fixture({
      prefs: [{ owner_id: "user-a", channels_json: '["email"]', muted_until: null }],
      quiet: { quiet_enabled: 1, quiet_start: "22:00", quiet_end: "07:00", timezone: "UTC" },
    });
    const res = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ channel: "email", space_id: "space-a", user_id: "user-a", kind: "run_failed", to: "qa-mail-sink@example.invalid", subject: "s", body: "b", notification_id: "n-3" }),
    }), env, {} as ExecutionContext);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ delivered: false, reason: "quiet_hours", deliver_after: "2026-12-17T07:00:00.000Z" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queues the held email and sends it once when the quiet window ends (T0-5)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T23:30:00.000Z"));
    const { env } = fixture({
      prefs: [{ owner_id: "user-a", channels_json: '["email"]', muted_until: null }],
      quiet: { quiet_enabled: 1, quiet_start: "22:00", quiet_end: "07:00", timezone: "UTC" },
    });
    const send = vi.fn(async (_message: unknown, _options?: { delaySeconds: number }) => {});
    (env as unknown as { NOTIFICATIONS_QUEUE: unknown }).NOTIFICATIONS_QUEUE = { send };
    const res = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ channel: "email", space_id: "space-a", user_id: "user-a", kind: "run_failed", to: "qa-mail-sink@example.invalid", subject: "s", body: "b", notification_id: "n-4" }),
    }), env, {} as ExecutionContext);
    expect(await res.json()).toMatchObject({ reason: "quiet_hours", deferred: true });
    expect(send.mock.calls[0]![1]).toEqual({ delaySeconds: 27_000 });
    const deliver = async () => {
      const entry = { id: "m", body: send.mock.calls[0]![0], attempts: 1, ack: vi.fn(), retry: vi.fn() };
      await worker.queue!({ queue: "naelao-notifications-queue", messages: [entry] } as never, env, {} as ExecutionContext);
      return entry;
    };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "mail-1" }), { status: 200 }));
    // An early arrival (the queue's 12 h cap) waits again.
    expect((await deliver()).ack).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date("2026-12-17T07:00:01.000Z"));
    expect((await deliver()).ack).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
