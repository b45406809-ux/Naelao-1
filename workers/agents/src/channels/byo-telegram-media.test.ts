// D12.8.4: media sent to the owner's own Telegram bot is fetched with that bot's vaulted token.
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { AgentsEnv } from "../index.js";

const env = () => ({
  ENVIRONMENT: "test",
  SCRIPTS_R2: {},
  PLATFORM_SECRET: "secret",
  TELEGRAM_BOT_TOKEN: "platform-token",
  PLATFORM_DB: { prepare: () => ({ bind: () => ({
    first: async () => ({ tenant_id: "tenant-a", status: "active", config_json: null, enabled: 1 }),
    all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 1 } }),
  }) }) } as unknown as D1Database,
  NAELAO_AGENT_DO: { idFromName: (n: string) => ({ toString: () => n }), get: () => ({ fetch: async () => Response.json({ ok: true }) }) },
  CREDENTIALS_WORKER: { fetch: async (request: Request) => Response.json({ value: request.url.includes("TELEGRAM_BOT_TOKEN") ? "space-token" : "webhook-secret" }) },
} as unknown as AgentsEnv);

afterEach(() => vi.unstubAllGlobals());

describe("BYO Telegram media", () => {
  it("asks Telegram for the file with the Space's token, not the platform's", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => { calls.push(String(input instanceof Request ? input.url : input)); return Response.json({ ok: false }); });
    await app.fetch(new Request("https://agents.naelao.com/channels/telegram/inbound/space-a", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "webhook-secret" },
      body: JSON.stringify({ update_id: 1, message: { message_id: 2, date: 1, chat: { id: 3, type: "private" }, from: { id: 3 }, photo: [{ file_id: "f1", file_size: 10 }] } }),
    }), env());
    const getFile = calls.filter((url) => url.includes("getFile"));
    expect(getFile).toHaveLength(1);
    expect(getFile[0]).toContain("/botspace-token/");
  });
});
