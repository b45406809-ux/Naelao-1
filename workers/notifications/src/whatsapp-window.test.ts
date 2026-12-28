// D12.M5.3: outside 24 hours a free-form WhatsApp message never reaches the provider.
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

const env = (receivedAt: number | null): NotificationsEnv => ({
  ENVIRONMENT: "test", RESEND_API_KEY: "resend", WEBHOOK_SIGNING_SECRET: "secret",
  WHATSAPP_ACCESS_TOKEN: "token", WHATSAPP_PHONE_NUMBER_ID: "123456",
  PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
    first: async () => sql.includes("whatsapp_last_inbound") ? (receivedAt === null ? null : { received_at: receivedAt })
      : sql.includes("FROM orgs") ? { status: "active" } : { config_json: "{}" },
    run: async () => ({ success: true, meta: { changes: 1 } }),
  }) }) } as unknown as D1Database,
});

async function send(receivedAt: number | null) {
  const provider = vi.fn(async () => Response.json({ messages: [{ id: "wamid.1" }] }));
  vi.stubGlobal("fetch", provider);
  const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
    body: JSON.stringify({ channel: "whatsapp", space_id: "space", to: "+15551234567", body: "Following up" }),
  }), env(receivedAt), {} as ExecutionContext);
  return { result: await response.json() as { delivered?: boolean; reason?: string }, provider };
}

describe("WhatsApp 24-hour window", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("blocks a follow-up 25 hours later without calling Meta", async () => {
    const { result, provider } = await send(Math.floor(Date.now() / 1000) - 25 * 3600);
    expect(result).toMatchObject({ delivered: false, reason: expect.stringContaining("whatsapp_window_closed") });
    expect(provider).not.toHaveBeenCalled();
  });

  it("sends inside the window and when nothing was recorded", async () => {
    for (const at of [Math.floor(Date.now() / 1000) - 3600, null]) {
      const { result, provider } = await send(at);
      expect(result.delivered).toBe(true);
      expect(provider).toHaveBeenCalled();
    }
  });
});
