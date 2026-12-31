// D12.M5.3: outside 24 hours a free-form WhatsApp message never reaches the provider.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

const env = (receivedAt: number | null, writes: Array<{ sql: string; args: unknown[] }> = []): NotificationsEnv => ({
  ENVIRONMENT: "test", RESEND_API_KEY: "resend", WEBHOOK_SIGNING_SECRET: "secret",
  WHATSAPP_ACCESS_TOKEN: "token", WHATSAPP_PHONE_NUMBER_ID: "123456",
  PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({
    first: async () => sql.includes("whatsapp_last_inbound") ? (receivedAt === null ? null : { received_at: receivedAt })
      : sql.includes("FROM orgs") ? { status: "active" } : { config_json: "{}" },
    run: async () => { writes.push({ sql, args }); return { success: true, meta: { changes: 1 } }; },
  }) }) } as unknown as D1Database,
});

async function send(receivedAt: number | null, writes: Array<{ sql: string; args: unknown[] }> = []) {
  const provider = vi.fn(async () => Response.json({ messages: [{ id: "wamid.1" }] }));
  vi.stubGlobal("fetch", provider);
  const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
    body: JSON.stringify({ channel: "whatsapp", space_id: "space", to: "+15551234567", body: "Following up" }),
  }), env(receivedAt, writes), {} as ExecutionContext);
  return { result: await response.json() as { delivered?: boolean; reason?: string }, provider };
}

describe("WhatsApp 24-hour window", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("blocks a follow-up 25 hours later without calling Meta", async () => {
    const { result, provider } = await send(Math.floor(Date.now() / 1000) - 25 * 3600);
    expect(result).toMatchObject({ delivered: false, reason: expect.stringContaining("whatsapp_window_closed") });
    expect(provider).not.toHaveBeenCalled();
  });

  it("tells the owner once a day that the follow-up was not sent", async () => {
    const writes: Array<{ sql: string; args: unknown[] }> = [];
    await send(Math.floor(Date.now() / 1000) - 25 * 3600, writes);
    const notice = writes.find((write) => write.sql.includes("INTO notifications ("))!;
    expect(notice.sql).toContain("INSERT OR IGNORE");
    expect(notice.args).toEqual([`wa-window:space:15551234567:${new Date().toISOString().slice(0, 10)}`, "A WhatsApp message was not sent", expect.stringContaining("ending 4567"), "space", "tenant"]);
  });

  it("sends inside the window and when nothing was recorded", async () => {
    for (const at of [Math.floor(Date.now() / 1000) - 3600, null]) {
      const { result, provider } = await send(at);
      expect(result.delivered).toBe(true);
      expect(provider).toHaveBeenCalled();
    }
  });
});
