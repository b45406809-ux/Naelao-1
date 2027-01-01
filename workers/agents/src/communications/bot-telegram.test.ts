import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connectBotTelegram, disconnectBotTelegram, linkBotTelegram, receiveBotTelegram, type BotTelegramPorts } from "./bot-telegram.js";

const TOKEN = `123456:${"a".repeat(35)}`;
const scope = { tenantId: "t", spaceId: "s", projectId: "p", userId: "owner" };

function d1(schema: string[]): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  for (const statement of schema) sqlite.exec(statement);
  const prepare = (sql: string) => {
    const bound = (values: (string | number | null)[]) => ({
      first: async () => sqlite.prepare(sql).get(...values) ?? null,
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
      bind: (...next: (string | number | null)[]) => bound(next),
    });
    return bound([]);
  };
  return { prepare, batch: async (statements: Array<{ run(): Promise<unknown> }>) => Promise.all(statements.map((s) => s.run())) } as unknown as D1Database;
}

function setup(webhookUrl = "") {
  const sql = [
    readFileSync(join(__dirname, "../../../../infra/migrations/0360_bot_telegram_connections.sql"), "utf8"),
    "CREATE TABLE channel_pairings (channel TEXT, external_id TEXT, space_id TEXT, tenant_id TEXT, project_id TEXT, paired_by TEXT, PRIMARY KEY (channel, external_id))",
  ];
  const db = d1([...sql, "CREATE TABLE spaces (id TEXT, tenant_id TEXT)", "INSERT INTO spaces VALUES ('s','t')"]);
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  const vault = new Map<string, string>();
  let now = 1_000;
  const ports: BotTelegramPorts = {
    db, publicUrl: "https://api.example.test", now: () => now,
    storeToken: async (_scope, name, value) => { vault.set(name, value); return true; },
    readToken: async (_t, _s, name) => vault.get(name) ?? null,
    deleteToken: async (_t, _s, name) => vault.delete(name),
    forward: vi.fn(async () => {}),
    fetch: (async (url: string, init?: RequestInit) => {
      const method = url.split("/").pop()!, body = init?.body ? JSON.parse(String(init.body)) : {};
      sent.push({ method, body });
      const result = method === "getMe" ? { id: 123456, username: "my_bot" } : method === "getWebhookInfo" ? { url: webhookUrl } : {};
      return Response.json({ ok: true, result });
    }) as unknown as typeof fetch,
  };
  const secret = () => String(sent.find((call) => call.method === "setWebhook")!.body["secret_token"]);
  const update = (text: string, chat = 42, header = secret()) => receiveBotTelegram(ports, "s", "123456", header, { message: { chat: { id: chat, type: "private" }, text } });
  return { ports, sent, vault, update, secret, advance: (ms: number) => { now += ms; } };
}
const code = (result: { body: Record<string, unknown> }) => String(result.body["link_url"]).split("start=")[1]!;

describe("one Telegram bot per Naelao bot", () => {
  it("connects, links the owner's chat once, and forwards only that chat's messages as that bot's", async () => {
    const f = setup();
    const connected = await connectBotTelegram(f.ports, scope, TOKEN);
    expect(connected).toMatchObject({ status: 201, body: { connected: true, username: "my_bot" } });
    expect(f.sent.find((c) => c.method === "setWebhook")!.body["url"]).toBe("https://api.example.test/channels/telegram/bots/s/123456");

    await f.update("hello");
    expect(f.ports.forward).not.toHaveBeenCalled();
    expect(f.sent.at(-1)!.body).toEqual({ chat_id: "42", text: "This bot is private.", link_preview_options: { is_disabled: true } });

    expect(await f.update(`/start ${code(connected)}`)).toMatchObject({ body: { linked: true } });
    expect(await f.update(`/start ${code(connected)}`, 99)).not.toMatchObject({ body: { linked: true } });

    await f.update("hello");
    expect(f.ports.forward).toHaveBeenCalledWith("t", "s", expect.objectContaining({ telegramBotId: "123456", projectId: "p" }));
    await f.update("hello", 99);
    expect(f.ports.forward).toHaveBeenCalledTimes(1);
  });

  it("refuses a wrong secret, an expired link, and a token already serving another webhook", async () => {
    const f = setup();
    const connected = await connectBotTelegram(f.ports, scope, TOKEN);
    expect(await f.update("hi", 42, "wrong")).toMatchObject({ status: 401 });
    f.advance(16 * 60_000);
    expect(await f.update(`/start ${code(connected)}`)).not.toMatchObject({ body: { linked: true } });
    const fresh = await linkBotTelegram(f.ports, scope);
    expect(await f.update(`/start ${code(fresh)}`)).toMatchObject({ body: { linked: true } });

    const busy = setup("https://elsewhere.example/hook");
    expect(await connectBotTelegram(busy.ports, scope, TOKEN)).toMatchObject({ status: 409 });
    expect(busy.vault.size).toBe(0);
  });

  it("keeps a picture sent to the bot before passing the message on", async () => {
    const f = setup();
    const storeMedia = vi.fn(async () => {});
    f.ports.storeMedia = storeMedia;
    const connected = await connectBotTelegram(f.ports, scope, TOKEN);
    await f.update(`/start ${code(connected)}`);
    const raw = { message: { chat: { id: 42, type: "private" }, message_id: 5, caption: "what is this", photo: [{ file_id: "f" }] } };
    await receiveBotTelegram(f.ports, "s", "123456", f.secret(), raw);
    expect(storeMedia).toHaveBeenCalledWith("t", "s", raw, TOKEN);
    expect(f.ports.forward).toHaveBeenCalledOnce();
  });

  it("disconnecting removes the pairing, the token and the way in", async () => {
    const f = setup();
    const connected = await connectBotTelegram(f.ports, scope, TOKEN);
    await f.update(`/start ${code(connected)}`);
    const secret = f.secret();
    await disconnectBotTelegram(f.ports, scope);
    expect(f.vault.size).toBe(0);
    expect(await f.update("hello", 42, secret)).toMatchObject({ status: 401 });
    expect(await f.ports.db.prepare("SELECT COUNT(*) AS n FROM channel_pairings").first<{ n: number }>()).toEqual({ n: 0 });
  });
});
