// D18.M3.1 (T0-11..T0-13, fixes D-021): a synchronous operation ID whose last attempt was `not_sent`
// made no provider call, so the same ID may dispatch again. Accepted and ambiguous IDs never resend.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

type Row = { outcome: string; last_http_status: number | null; provider_receipt_id: string | null; failure_code: string | null };

function fakeEnv(seed: Array<[string, Row]> = []) {
  const rows = new Map<string, Row>(seed);
  const keyOf = (tenant: unknown, notificationId: unknown, channel: unknown, provider: unknown) =>
    [tenant, notificationId, channel, provider].join("\u0000");
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          const key = args.slice(0, 4).join("\u0000");
          return {
            async first<T>() {
              if (sql.includes("FROM orgs")) return { status: "active" } as T;
              if (sql.includes("SELECT outcome,last_http_status,provider_receipt_id,failure_code")) return (rows.get(key) ?? null) as T | null;
              return null;
            },
            async run() {
              if (sql.includes("INSERT OR IGNORE INTO notification_delivery_attempts")) {
                if (rows.has(key)) return { success: true, meta: { changes: 0 } };
                rows.set(key, { outcome: "attempt_ambiguous", last_http_status: null, provider_receipt_id: null, failure_code: "dispatch_in_progress" });
                return { success: true, meta: { changes: 1 } };
              }
              if (sql.includes("AND outcome='not_sent'")) {
                // Reclaim of a not_sent operation: conditional on the stored outcome, so exactly one racer wins.
                const [, , tenant, notificationId, channel, provider] = args;
                const rowKey = keyOf(tenant, notificationId, channel, provider);
                const row = rows.get(rowKey);
                if (!row || row.outcome !== "not_sent") return { success: true, meta: { changes: 0 } };
                rows.set(rowKey, { outcome: "attempt_ambiguous", last_http_status: null, provider_receipt_id: null, failure_code: "dispatch_in_progress" });
                return { success: true, meta: { changes: 1 } };
              }
              if (sql.includes("UPDATE notification_delivery_attempts")) {
                const [status, httpStatus, receipt, failure, , , , tenant, notificationId, channel, provider] = args;
                const rowKey = keyOf(tenant, notificationId, channel, provider);
                const row = rows.get(rowKey);
                if (!row || row.failure_code !== "dispatch_in_progress") return { success: true, meta: { changes: 0 } };
                rows.set(rowKey, { outcome: String(status), last_http_status: (httpStatus as number | null) ?? null,
                  provider_receipt_id: (receipt as string | null) ?? row.provider_receipt_id, failure_code: (failure as string | null) ?? null });
                return { success: true, meta: { changes: 1 } };
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const notificationsEnv: NotificationsEnv = {
    ENVIRONMENT: "test", RESEND_API_KEY: "test-key", RESEND_API_URL: "https://resend.test",
    WEBHOOK_SIGNING_SECRET: "test-secret", PLATFORM_DB: db as unknown as D1Database,
  };
  return { notificationsEnv, rows, emailKey: keyOf("tenant-a", "op-1", "email", "resend") };
}

function notify(notificationId: string) {
  return new Request("https://notifications/internal/notify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
    body: JSON.stringify({ channel: "email", notification_id: notificationId, to: "private-recipient@example.test", subject: "s", body: "b" }),
  });
}

describe("D18.M3.1 synchronous re-dispatch semantics", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("T0-11: a retry with the same ID after not_sent dispatches and records the outcome", async () => {
    const fixture = fakeEnv();
    const egress = vi.fn(async () => Response.json({ id: "receipt_9" }));
    vi.stubGlobal("fetch", egress);
    // First attempt: preflight denial, no provider egress.
    const denied = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ channel: "email", notification_id: "op-1", subject: "s", body: "b" }),
    }), fixture.notificationsEnv, {} as ExecutionContext);
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(fixture.rows.get(fixture.emailKey)?.outcome).toBe("not_sent");
    expect(egress).not.toHaveBeenCalled();
    // Retry with the same ID and a valid recipient.
    const retry = await worker.fetch!(notify("op-1"), fixture.notificationsEnv, {} as ExecutionContext);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ outcome: "provider_accepted", accepted: true, provider_receipt_id: "receipt_9" });
    expect(egress).toHaveBeenCalledOnce();
  });

  it("T0-12: an in-flight or crash-abandoned claim is never re-dispatched under the same ID", async () => {
    const fixture = fakeEnv([[fixture0Key(), { outcome: "attempt_ambiguous", last_http_status: null, provider_receipt_id: null, failure_code: "dispatch_in_progress" }]]);
    const egress = vi.fn(async () => Response.json({ id: "receipt_x" }));
    vi.stubGlobal("fetch", egress);
    const response = await worker.fetch!(notify("op-1"), fixture.notificationsEnv, {} as ExecutionContext);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ outcome: "attempt_ambiguous", reconcile_required: true });
    expect(egress).not.toHaveBeenCalled();
  });

  it("T0-13: 100 concurrent same-ID requests after not_sent cause exactly one provider call", async () => {
    const fixture = fakeEnv([[fixture0Key(), { outcome: "not_sent", last_http_status: null, provider_receipt_id: null, failure_code: "email_recipient_missing" }]]);
    const egress = vi.fn(async () => { await new Promise((r) => setTimeout(r, 2)); return Response.json({ id: "receipt_c" }); });
    vi.stubGlobal("fetch", egress);
    await Promise.all(Array.from({ length: 100 }, () => worker.fetch!(notify("op-1"), fixture.notificationsEnv, {} as ExecutionContext)));
    expect(egress).toHaveBeenCalledOnce();
  });

  it("an accepted ID is replayed and never sent again", async () => {
    const fixture = fakeEnv([[fixture0Key(), { outcome: "provider_accepted", last_http_status: 200, provider_receipt_id: "receipt_old", failure_code: null }]]);
    const egress = vi.fn(async () => Response.json({ id: "receipt_new" }));
    vi.stubGlobal("fetch", egress);
    const response = await worker.fetch!(notify("op-1"), fixture.notificationsEnv, {} as ExecutionContext);
    expect(await response.json()).toMatchObject({ outcome: "provider_accepted", provider_receipt_id: "receipt_old", idempotent_replay: true });
    expect(egress).not.toHaveBeenCalled();
  });
});

function fixture0Key(): string {
  return ["tenant-a", "op-1", "email", "resend"].join("\u0000");
}
