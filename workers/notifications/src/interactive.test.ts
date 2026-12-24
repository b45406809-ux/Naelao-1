import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

async function isValidCredentialToken(token: string | null, tenantId: string, spaceId: string): Promise<boolean> {
  if (!token) return false;
  const parts: Record<string, string> = {};
  for (const part of token.split(",")) {
    const separator = part.indexOf("=");
    if (separator <= 0) return false;
    parts[part.slice(0, separator)] = part.slice(separator + 1);
  }
  if (!parts.t || !parts.v3 || parts.aid !== "notifications-channel-reply" || parts.tid !== tenantId) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode("platform-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const signature = new Uint8Array((parts.v3.match(/.{2}/g) ?? []).map((byte: string) => Number.parseInt(byte, 16)));
  return crypto.subtle.verify(
    "HMAC", key, signature,
    new TextEncoder().encode(`${tenantId}:${spaceId}:notifications-channel-reply::${parts.t}`)
  );
}
function env(): NotificationsEnv {
  return { ENVIRONMENT: "test", RESEND_API_KEY: "resend", RESEND_API_URL: "https://api.resend.test", WEBHOOK_SIGNING_SECRET: "secret",
    TELEGRAM_BOT_TOKEN: "telegram-test", WHATSAPP_ACCESS_TOKEN: "123456789012345:meta-test",
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("FROM orgs") ? { status: "active" } : { config_json: "{}" },
      run: async () => ({ success: true, meta: { changes: 1 } }),
    }) }) } as unknown as D1Database,
  };
}
describe("interactive mobile approval delivery", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("returns a Resend acceptance receipt without claiming inbox delivery", async () => {
    const outbound = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Idempotency-Key")).toBe("product-auth:operation-1");
      return Response.json({ id: "email_receipt_123" });
    });
    vi.stubGlobal("fetch", outbound);
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "email", to: "customer@example.net", body: "Your message", notification_id: "product-auth:operation-1" }),
    }), env(), {} as ExecutionContext);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      delivered: true,
      accepted: true,
      outcome: "provider_accepted",
      provider_receipt_id: "email_receipt_123",
      notification_id: "product-auth:operation-1",
      outcome_recorded: true,
    });
  });

  it("rejects oversized and malformed synchronous notify payloads before provider egress", async () => {
    const outbound = vi.fn();
    vi.stubGlobal("fetch", outbound);
    const fetchWorker = worker.fetch;
    if (!fetchWorker) throw new Error("notifications fetch handler missing");
    const oversized = await fetchWorker(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "email", to: "customer@example.net", body: "x".repeat(270 * 1024) }),
    }), env(), {} as ExecutionContext);
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ error_code: "request_body_too_large" });

    const malformed = await fetchWorker(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: "{",
    }), env(), {} as ExecutionContext);
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error_code: "invalid_request_body" });
    expect(outbound).not.toHaveBeenCalled();
  });

  it("sends a picture to Telegram as a photo with its caption", async () => {
    const outbound = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.telegram.org/bottelegram-test/sendPhoto");
      const form = init?.body as FormData;
      expect(form.get("chat_id")).toBe("42");
      expect(form.get("caption")).toBe("a cat");
      expect((form.get("photo") as unknown as Blob).size).toBe(300 * 1024);
      return Response.json({ ok: true, result: { message_id: 7 } });
    });
    vi.stubGlobal("fetch", outbound);
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "telegram", to: "42", message: "a cat", space_id: "s", notification_id: "picture-1", photo: { base64: btoa("x".repeat(300 * 1024)), filename: "cat.png" } }),
    }), env(), {} as ExecutionContext);
    const reply = await response.json();
    expect(reply).toMatchObject({ delivered: true });
    expect(outbound).toHaveBeenCalledOnce();
  });

  it("blocks synchronous delivery for suspended tenants", async () => {
    const outbound = vi.fn();
    vi.stubGlobal("fetch", outbound);
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "email", to: "customer@example.net", body: "Hello" }),
    }), {
      ...env(),
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ status: "suspended" }) }) }) } as unknown as D1Database,
    }, {} as ExecutionContext);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ delivered: false, reason: "tenant_suspended" });
    expect(outbound).not.toHaveBeenCalled();
  });

  it("blocks outbound delivery when the supplied Space is inactive or belongs to another tenant", async () => {
    const outbound = vi.fn();
    vi.stubGlobal("fetch", outbound);
    const db = { prepare: (sql: string) => ({ bind: () => ({ first: async () => {
      if (sql.includes("SELECT s.id FROM spaces")) return null;
      return sql.includes("FROM orgs") ? { status: "active" } : null;
    }, run: async () => ({ success: true, meta: { changes: 1 } }) }) }) } as unknown as D1Database;
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "email", space_id: "space", to: "customer@example.net", body: "Hello" }),
    }), { ...env(), PLATFORM_DB: db }, {} as ExecutionContext);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ delivered: false, reason: "space_inactive" });
    expect(outbound).not.toHaveBeenCalled();
  });

  it("reports the sender actually configured on the outbound Resend request", async () => {
    const outbound = vi.fn(async () => Response.json({ id: "email-1" }));
    vi.stubGlobal("fetch", outbound);
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "email", space_id: "space", to: "customer@example.net", subject: "Hello", body: "World", reply_to: "reply-a1@example.test", notification_id: "product-auth:operation-1" }),
    }), { ...env(), RESEND_FROM_ADDRESS: "team@example.org" }, {} as ExecutionContext);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ delivered: true, channel: "email", from: "team@example.org" });
    const payload = JSON.parse((outbound.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(payload.from).toBe("team@example.org");
    expect(payload.reply_to).toBe("reply-a1@example.test");
    expect(new Headers((outbound.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get("Idempotency-Key")).toBe("product-auth:operation-1");
    expect((outbound.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBeInstanceOf(AbortSignal);
    expect((outbound.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("manual");
  });

  for (const channel of ["telegram", "whatsapp"]) it(`sends provider-format review buttons for ${channel}`, async () => {
    const outbound = vi.fn(async () => Response.json({ ok: true })); vi.stubGlobal("fetch", outbound);
    const res = await worker.fetch!(new Request("https://notifications/internal/notify", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" }, body: JSON.stringify({ channel, space_id: "space", to: "1", body: "Urgent approval", actions: [{ id: "review:approval-1", label: "Review approval" }] }) }), env(), {} as ExecutionContext);
    expect(res.status).toBe(200);
    const payload = JSON.parse((outbound.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    if (channel === "telegram") expect(payload.reply_markup.inline_keyboard).toEqual([[{ text: "Review approval", callback_data: "review:approval-1" }]]);
    else expect(payload).toMatchObject({ type: "interactive", interactive: { type: "button", action: { buttons: [{ reply: { id: "review:approval-1" } }] } } });
  });
  it("keeps the Approve and Deny buttons on a Telegram approval", async () => {
    const outbound = vi.fn(async () => Response.json({ ok: true })); vi.stubGlobal("fetch", outbound);
    const actions = [{ id: `ad_${"a".repeat(48)}`, label: "Approve" }, { id: `ad_${"b".repeat(48)}`, label: "Deny" }];
    await worker.fetch!(new Request("https://notifications/internal/notify", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" }, body: JSON.stringify({ channel: "telegram", space_id: "space", to: "1", body: "Approval needed", actions }) }), env(), {} as ExecutionContext);
    const payload = JSON.parse((outbound.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(payload.reply_markup.inline_keyboard[0].map((button: { text: string }) => button.text)).toEqual(["Approve", "Deny"]);
  });
  it("reports provider rejection instead of claiming delivery", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Rejected", { status: 400 })));
    const res = await worker.fetch!(new Request("https://notifications/internal/notify", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" }, body: JSON.stringify({ channel: "whatsapp", space_id: "space", to: "1", message: "Escalation" }) }), env(), {} as ExecutionContext);
    expect(res.status).toBe(502); expect(await res.json()).toMatchObject({ delivered: false });
  });

  it("does not expose provider fetch errors that may contain a Telegram bot token URL", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("request failed https://api.telegram.org/bottelegram-secret-token/sendMessage");
    }));
    const credentials = { async fetch() { return Response.json({ value: "telegram-secret-token" }); } };
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "telegram", space_id: "space", to: "recipient", message: "hello" }),
    }), {
      ...env(), PLATFORM_SECRET: "platform-secret", CREDENTIALS_WORKER: credentials as unknown as Fetcher,
    }, {} as ExecutionContext);

    expect(response.status).toBe(409);
    const body = await response.text();
    expect(body).toContain("telegram send failed");
    expect(body).toContain('"outcome":"attempt_ambiguous"');
    expect(body).not.toContain("telegram-secret-token");
  });

  it("fails closed on oversized vault credential responses before channel egress", async () => {
    const outbound = vi.fn();
    vi.stubGlobal("fetch", outbound);
    const credentials = { async fetch() {
      return new Response(`{"value":"provider-token","padding":"${"x".repeat(20 * 1024)}"}`);
    } };
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "telegram", space_id: "space", to: "recipient", message: "hello" }),
    }), {
      ...env(), TELEGRAM_BOT_TOKEN: undefined, PLATFORM_SECRET: "platform-secret",
      CREDENTIALS_WORKER: credentials as unknown as Fetcher,
    }, {} as ExecutionContext);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ delivered: false, outcome: "not_sent" });
    expect(outbound).not.toHaveBeenCalled();
  });

  for (const channel of ["slack", "telegram"]) {
    it(`rejects oversized ${channel} response JSON and sets an upstream deadline`, async () => {
      const outbound = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
        JSON.stringify({ ok: true, padding: "x".repeat(20 * 1024) }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
      vi.stubGlobal("fetch", outbound);
      const credentials = { async fetch() { return Response.json({ value: "provider-token" }); } };
      const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
        body: JSON.stringify({ channel, space_id: "space", to: "recipient", message: "hello" }),
      }), {
        ...env(),
        PLATFORM_SECRET: "platform-secret",
        CREDENTIALS_WORKER: credentials as unknown as Fetcher,
      }, {} as ExecutionContext);

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ delivered: false });
      if (channel === "slack") {
        expect(new Headers(outbound.mock.calls[0]?.[1]?.headers).get("authorization")).toContain("provider-token");
      } else {
        expect(String(outbound.mock.calls[0]?.[0])).toContain("botprovider-token");
      }
      expect(outbound.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
      expect(outbound.mock.calls[0]?.[1]?.redirect).toBe("manual");
    });
  }

  it("uses an explicitly selected per-Space Meta direct transport even when platform Twilio is configured", async () => {
    const outbound = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ messages: [{ id: "wamid.1" }] }));
    vi.stubGlobal("fetch", outbound);
    const credentials = {
      async fetch(request: Request) {
        expect(request.headers.has("x-naelao-internal-token")).toBe(false);
        expect(await isValidCredentialToken(request.headers.get("x-naelao-credential-token"), "tenant", "space")).toBe(true);
        const name = new URL(request.url).pathname.split("/").at(-2);
        const value = name === "WHATSAPP_TRANSPORT" ? "meta"
          : name === "WHATSAPP_PHONE_NUMBER_ID" ? "123456789012345"
          : name === "WHATSAPP_ACCESS_TOKEN" ? "space-meta-token" : null;
        return value ? Response.json({ value }) : new Response("missing", { status: 404 });
      },
    };
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "whatsapp", space_id: "space", to: "+15551234567", message: "Hello" }),
    }), {
      ...env(), PLATFORM_SECRET: "platform-secret", CREDENTIALS_WORKER: credentials as unknown as Fetcher,
      TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "twilio-token", TWILIO_WHATSAPP_NUMBER: "+15550000000",
    }, {} as ExecutionContext);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ delivered: true, outcome: "provider_accepted", provider_receipt_id: "wamid.1" });
    expect(outbound).toHaveBeenCalledOnce();
    expect(outbound.mock.calls[0]?.[0]).toBe("https://graph.facebook.com/v26.0/123456789012345/messages");
    expect(new Headers(outbound.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer space-meta-token");
  });

  it("marks an installation-scoped Slack credential for reconnect after provider revocation", async () => {
    const updates: Array<{ sql: string; args: unknown[] }> = [];
    const db = { prepare(sql: string) { return { bind(...args: unknown[]) { return {
      async first() { return sql.includes("FROM orgs") ? { status: "active" } : { credential_name: "EXT_SLACK_install_conn_generation" }; },
      async run() { if (!sql.includes("notification_delivery_attempts")) updates.push({ sql, args }); return { success: true, meta: { changes: 1 } }; },
    }; } }; } };
    const credentials = { async fetch(request: Request) {
      expect(request.headers.has("x-naelao-internal-token")).toBe(false);
      expect(await isValidCredentialToken(request.headers.get("x-naelao-credential-token"), "tenant", "space")).toBe(true);
      return Response.json({ value: "xoxb-install-token" });
    } };
    const outbound = vi.fn(async () => Response.json({ ok: false, error: "token_revoked" })); vi.stubGlobal("fetch", outbound);
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "slack", space_id: "space", to: "D123", message: "Reply", installation_id: "install", provider_connection_id: "slack-main" }) }),
      { ...env(), PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: "platform-secret", CREDENTIALS_WORKER: credentials as unknown as Fetcher }, {} as ExecutionContext);
    expect(response.status).toBe(502);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.sql).toContain("status='error'");
    expect(updates[0]?.args).toContain("install");
    expect(outbound).toHaveBeenCalledOnce();
  });

  it("sends WhatsApp extension replies with that installation's phone-number ID and token", async () => {
    const updates: Array<{ sql: string; args: unknown[] }> = [];
    const db = { prepare(sql: string) { return { bind(...args: unknown[]) { return {
      async first() {
        if (sql.includes("FROM orgs")) return { status: "active" };
        if (sql.includes("SELECT credential_name")) return { credential_name: "EXT_WHATSAPP_install_connection_generation" };
        if (sql.includes("SELECT account_id")) return { account_id: "987654321012345" };
        return { config_json: "{}" };
      },
      async run() { if (!sql.includes("notification_delivery_attempts")) updates.push({ sql, args }); return { success: true, meta: { changes: 1 } }; },
    }; } }; } };
    const credentials = { async fetch(request: Request) {
      expect(new URL(request.url).pathname).toContain("EXT_WHATSAPP_install_connection_generation");
      return Response.json({ value: "installation-meta-token" });
    } };
    const outbound = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ messages: [{ id: "wamid.1" }] })); vi.stubGlobal("fetch", outbound);
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", { method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant" },
      body: JSON.stringify({ channel: "whatsapp", space_id: "space", to: "+15551234567", message: "Reply", installation_id: "install", provider_connection_id: "wa-main" }) }),
      { ...env(), PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: "platform-secret", CREDENTIALS_WORKER: credentials as unknown as Fetcher }, {} as ExecutionContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ delivered: true, outcome: "provider_accepted", provider_receipt_id: "wamid.1" });
    expect(outbound).toHaveBeenCalledOnce();
    expect(outbound.mock.calls[0]?.[0]).toBe("https://graph.facebook.com/v26.0/987654321012345/messages");
    expect(new Headers(outbound.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer installation-meta-token");
    expect(JSON.parse(outbound.mock.calls[0]?.[1]?.body as string)).toMatchObject({ messaging_product: "whatsapp", to: "+15551234567" });
  });
});
