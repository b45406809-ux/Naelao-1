import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

// Spec D12.M5.1 (wiring of channel-format into the send path) and D12.M5.2 (429 / 5xx retry,
// no blind resend after an ambiguous timeout). Specs: docs/specs/naelao-master-spec.md D12.8.6-7.
function env(): NotificationsEnv {
  return {
    ENVIRONMENT: "test",
    RESEND_API_KEY: "resend",
    RESEND_API_URL: "https://api.resend.test",
    WEBHOOK_SIGNING_SECRET: "secret",
    TELEGRAM_BOT_TOKEN: "telegram-test",
    DISCORD_BOT_TOKEN: "discord-test",
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("FROM orgs") ? { status: "active" } : { config_json: "{}" },
      run: async () => ({ success: true, meta: { changes: 1 } }),
    }) }) } as unknown as D1Database,
  };
}

async function notify(body: Record<string, unknown>) {
  return worker.fetch!(new Request("https://notifications/internal/notify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
    body: JSON.stringify(body),
  }), env(), {} as ExecutionContext);
}

describe("chat send: splitting and retry (D12.M5.1, D12.M5.2)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends a 5,000-character Discord answer as ordered parts of at most 2,000 characters", async () => {
    const paragraphs = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} ${"word ".repeat(18).trim()}.`);
    const text = paragraphs.join("\n\n");
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)).content as string);
      return Response.json({ id: `msg_${sent.length}` });
    }));
    const response = await notify({ channel: "discord", space_id: "space-1", to: "channel-1", message: text, notification_id: "n-discord-split" });
    expect(response.status).toBe(200);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    for (const part of sent) expect(part.length).toBeLessThanOrEqual(2000);
    expect(sent.join("\n\n").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " ").trim());
  });

  it("writes bold the way Slack reads it", async () => {
    let sent = "";
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => { sent = String(init?.body); return Response.json({ ok: true, ts: "1.2" }); }));
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "slack", space_id: "space", to: "C1", body: "**Due today**" }),
    }), { ...env(), SLACK_BOT_TOKEN: "slack-test" } as NotificationsEnv, {} as ExecutionContext);
    expect(await response.json()).toMatchObject({ delivered: true });
    expect(JSON.parse(sent).text).toBe("*Due today*");
  });

  it("honours Telegram 429 retry_after by resending the same message after the wait", async () => {
    const calls: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls.push(Date.now());
      if (calls.length === 1) {
        return Response.json({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 1 } }, { status: 429 });
      }
      return Response.json({ ok: true, result: { message_id: 42 } });
    }));
    const started = Date.now();
    const response = await notify({ channel: "telegram", space_id: "space-1", to: "1", message: "hello", notification_id: "n-tg-429" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ delivered: true, provider_receipt_id: "42" });
    expect(calls.length).toBe(2);
    expect(calls[1]! - started).toBeGreaterThanOrEqual(950);
  });

  it("retries a 5xx at most three times and then reports the failure", async () => {
    const fetchMock = vi.fn(async () => new Response("upstream down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await notify({ channel: "telegram", space_id: "space-1", to: "1", message: "hello", notification_id: "n-tg-5xx" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(response.status).not.toBe(200);
  });

  it("does not blind-resend after a timeout where the outcome is unknown", async () => {
    const fetchMock = vi.fn(async () => { throw new DOMException("The operation timed out.", "TimeoutError"); });
    vi.stubGlobal("fetch", fetchMock);
    const response = await notify({ channel: "telegram", space_id: "space-1", to: "1", message: "hello", notification_id: "n-tg-timeout" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({ delivered: false, outcome: "attempt_ambiguous", reconcile_required: true });
  });
});
