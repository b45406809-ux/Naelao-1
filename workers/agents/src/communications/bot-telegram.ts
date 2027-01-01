import { errorLabel } from "@naelao/http";
/** D12.M9.2: one Telegram bot per Naelao bot. The owner or an admin connects it with a BotFather token and links their
 *  own chat with a one-time code; only linked chats reach the bot. */
export interface BotTelegramScope { tenantId: string; spaceId: string; projectId: string; userId: string }

export interface BotTelegramPorts {
  db: D1Database;
  publicUrl: string;
  platformToken?: string | undefined;
  storeToken(scope: BotTelegramScope, name: string, value: string): Promise<boolean>;
  readToken(tenantId: string, spaceId: string, name: string): Promise<string | null>;
  deleteToken(tenantId: string, spaceId: string, name: string): Promise<boolean>;
  forward(tenantId: string, spaceId: string, body: Record<string, unknown>): Promise<void>;
  /** Keeps what was sent with a message as that message's attachments. */
  storeMedia?(tenantId: string, spaceId: string, raw: Record<string, unknown>, botToken: string): Promise<void>;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Row {
  bot_id: string; tenant_id: string; space_id: string; project_id: string; username: string; credential_name: string;
  webhook_secret_sha256: string; link_code_sha256: string | null; link_expires_at: number | null; link_user_id: string | null;
}

export type BotTelegramResult = { status: number; body: Record<string, unknown> };
const LINK_TTL_MS = 15 * 60_000;

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
const random = () => hex(crypto.getRandomValues(new Uint8Array(24)));
const fail = (status: number, error_code: string): BotTelegramResult => ({ status, body: { error_code } });

async function telegram(ports: BotTelegramPorts, token: string, method: string, body?: Record<string, unknown>) {
  const response = await (ports.fetch ?? fetch)(`https://api.telegram.org/bot${token}/${method}`, {
    ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  return await response.json() as { ok?: boolean; result?: Record<string, unknown> };
}

/** Telegram shows a spinner on a pressed button until the press is answered. */
export async function answerTelegramPress(token: string, pressId: string): Promise<void> {
  await telegram({} as BotTelegramPorts, token, "answerCallbackQuery", { callback_query_id: pressId }).catch(() => {});
}

const forScope = (ports: BotTelegramPorts, scope: BotTelegramScope) => ports.db
  .prepare("SELECT * FROM bot_telegram_connections WHERE tenant_id=? AND space_id=? AND project_id=?")
  .bind(scope.tenantId, scope.spaceId, scope.projectId).first<Row>();

async function view(ports: BotTelegramPorts, row: Row | null): Promise<Record<string, unknown>> {
  if (!row) return { connected: false };
  const linked = await ports.db.prepare("SELECT COUNT(*) AS n FROM channel_pairings WHERE tenant_id=? AND channel='telegram' AND space_id=? AND external_id LIKE ?")
    .bind(row.tenant_id, row.space_id, `${row.bot_id}:%`).first<{ n: number }>();
  return { connected: true, username: row.username, linked_chats: linked?.n ?? 0 };
}

/** A fresh one-time link for this person's own chat with the bot. */
async function newLink(ports: BotTelegramPorts, scope: BotTelegramScope, row: Row): Promise<string> {
  const code = random();
  await ports.db.prepare("UPDATE bot_telegram_connections SET link_code_sha256=?, link_expires_at=?, link_user_id=? WHERE tenant_id=? AND bot_id=?")
    .bind(await sha256(code), (ports.now ?? Date.now)() + LINK_TTL_MS, scope.userId, row.tenant_id, row.bot_id).run();
  return `https://t.me/${row.username}?start=link_${code}`;
}

export async function botTelegramStatus(ports: BotTelegramPorts, scope: BotTelegramScope): Promise<BotTelegramResult> {
  return { status: 200, body: await view(ports, await forScope(ports, scope)) };
}

export async function linkBotTelegram(ports: BotTelegramPorts, scope: BotTelegramScope): Promise<BotTelegramResult> {
  const row = await forScope(ports, scope);
  if (!row) return fail(404, "telegram_not_connected");
  return { status: 200, body: { link_url: await newLink(ports, scope, row) } };
}

export async function connectBotTelegram(ports: BotTelegramPorts, scope: BotTelegramScope, botToken: unknown): Promise<BotTelegramResult> {
  const token = typeof botToken === "string" ? botToken.trim() : "";
  if (!/^[0-9]{5,20}:[A-Za-z0-9_-]{20,128}$/.test(token)) return fail(400, "telegram_bot_token_invalid");
  if (ports.platformToken && token === ports.platformToken) return fail(400, "platform_bot_token_not_allowed");
  if (await forScope(ports, scope)) return fail(409, "telegram_already_connected");
  let botId = "", username = "";
  try {
    const me = await telegram(ports, token, "getMe");
    if (!me.ok || !me.result?.["id"]) return fail(400, "telegram_bot_token_rejected");
    botId = String(me.result["id"]);
    username = String(me.result["username"] ?? botId);
  } catch { return fail(503, "telegram_unavailable"); }
  const webhookUrl = `${ports.publicUrl.replace(/\/$/, "")}/channels/telegram/bots/${encodeURIComponent(scope.spaceId)}/${botId}`;
  try {
    // A token in use elsewhere keeps its webhook; taking it over would silently break that other service.
    const info = await telegram(ports, token, "getWebhookInfo");
    const current = String(info.result?.["url"] ?? "");
    if (!info.ok) return fail(503, "telegram_unavailable");
    if (current && current !== webhookUrl) return fail(409, "telegram_webhook_already_configured");
  } catch { return fail(503, "telegram_unavailable"); }
  const credentialName = `TELEGRAM_BOT_${botId}`, secret = random();
  if (!await ports.storeToken(scope, credentialName, token)) return fail(502, "credential_store_failed");
  // bot_id is the primary key across tenants: a Telegram bot already serving another Naelao bot is not taken over.
  const inserted = await ports.db.prepare(`INSERT OR IGNORE INTO bot_telegram_connections (bot_id,tenant_id,space_id,project_id,username,credential_name,webhook_secret_sha256,created_by,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(botId, scope.tenantId, scope.spaceId, scope.projectId, username, credentialName, await sha256(secret), scope.userId, (ports.now ?? Date.now)()).run();
  if (inserted.meta.changes !== 1) return fail(409, "telegram_bot_already_connected");
  const registered = await telegram(ports, token, "setWebhook", { url: webhookUrl, secret_token: secret, allowed_updates: ["message"] }).catch(() => ({ ok: false }));
  if (!registered.ok) {
    await ports.db.prepare("DELETE FROM bot_telegram_connections WHERE tenant_id=? AND bot_id=?").bind(scope.tenantId, botId).run();
    await ports.deleteToken(scope.tenantId, scope.spaceId, credentialName);
    return fail(502, "telegram_webhook_registration_failed");
  }
  const row = (await forScope(ports, scope))!;
  return { status: 201, body: { ...await view(ports, row), link_url: await newLink(ports, scope, row) } };
}

export async function disconnectBotTelegram(ports: BotTelegramPorts, scope: BotTelegramScope): Promise<BotTelegramResult> {
  const row = await forScope(ports, scope);
  if (!row) return { status: 200, body: { connected: false } };
  await ports.db.batch([
    ports.db.prepare("DELETE FROM channel_pairings WHERE tenant_id=? AND channel='telegram' AND space_id=? AND external_id LIKE ?").bind(row.tenant_id, row.space_id, `${row.bot_id}:%`),
    ports.db.prepare("DELETE FROM bot_telegram_connections WHERE tenant_id=? AND bot_id=?").bind(row.tenant_id, row.bot_id),
  ]);
  // Without a row every update is refused, so a failed provider call leaves nothing reachable.
  const token = await ports.readToken(row.tenant_id, row.space_id, row.credential_name);
  if (token) await telegram(ports, token, "deleteWebhook", {}).catch(() => {});
  await ports.deleteToken(row.tenant_id, row.space_id, row.credential_name);
  return { status: 200, body: { connected: false } };
}

export async function receiveBotTelegram(
  ports: BotTelegramPorts, spaceId: string, botId: string, secretHeader: string | null, raw: Record<string, unknown>,
): Promise<BotTelegramResult> {
  const space = await ports.db.prepare("SELECT tenant_id FROM spaces WHERE id=?").bind(spaceId).first<{ tenant_id: string }>();
  const row = space && await ports.db.prepare("SELECT * FROM bot_telegram_connections WHERE tenant_id=? AND space_id=? AND bot_id=?").bind(space.tenant_id, spaceId, botId).first<Row>();
  if (!row || !secretHeader || await sha256(secretHeader) !== row.webhook_secret_sha256) return fail(401, "invalid_signature");
  const message = raw["message"] as { chat?: { id?: number; type?: string }; text?: string } | undefined;
  if (!message?.chat?.id || message.chat.type !== "private") return { status: 200, body: { ok: true, skipped: true } };
  const chatId = String(message.chat.id), external = `${botId}:${chatId}`;
  const reply = async (text: string) => {
    const token = await ports.readToken(row.tenant_id, row.space_id, row.credential_name);
    if (token) await telegram(ports, token, "sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } }).catch(() => {});
  };
  const code = /^\/start link_([a-f0-9]{48})$/.exec(String(message.text ?? "").trim())?.[1];
  if (code) {
    // Single use: the update clears the code only while it is still the current, unexpired one.
    const claimed = row.link_user_id && await ports.db.prepare(
      "UPDATE bot_telegram_connections SET link_code_sha256=NULL, link_expires_at=NULL WHERE tenant_id=? AND bot_id=? AND link_code_sha256=? AND link_expires_at>?",
    ).bind(row.tenant_id, botId, await sha256(code), (ports.now ?? Date.now)()).run();
    if (!claimed || claimed.meta.changes !== 1) {
      await reply("That link has expired. Make a new one on the bot's page in Naelao.");
      return { status: 200, body: { ok: true } };
    }
    await ports.db.prepare(`INSERT INTO channel_pairings (channel,external_id,space_id,tenant_id,project_id,paired_by) VALUES ('telegram',?,?,?,?,?)
      ON CONFLICT (channel,external_id) DO UPDATE SET space_id=excluded.space_id,tenant_id=excluded.tenant_id,project_id=excluded.project_id,paired_by=excluded.paired_by`)
      .bind(external, row.space_id, row.tenant_id, row.project_id, row.link_user_id).run();
    await reply("Connected. Send a message to start.");
    return { status: 200, body: { ok: true, linked: true } };
  }
  const paired = await ports.db.prepare("SELECT 1 AS found FROM channel_pairings WHERE tenant_id=? AND channel='telegram' AND external_id=? AND space_id=?")
    .bind(row.tenant_id, external, row.space_id).first();
  if (!paired) {
    await reply("This bot is private.");
    return { status: 200, body: { ok: true, skipped: true } };
  }
  const media = message as Record<string, unknown>;
  if (ports.storeMedia && ["photo", "document", "voice", "audio", "video", "video_note", "animation"].some((kind) => media[kind])) {
    const token = await ports.readToken(row.tenant_id, row.space_id, row.credential_name);
    // A file that cannot be kept must not cost the person their message.
    if (token) await ports.storeMedia(row.tenant_id, row.space_id, raw, token).catch((error) => console.warn("[channels] bot media not stored:", errorLabel(error)));
  }
  await ports.forward(row.tenant_id, row.space_id, { raw, spaceId: row.space_id, tenantId: row.tenant_id, projectId: row.project_id, telegramBotId: botId, allowExecutiveRouting: true, apiKey: "" });
  return { status: 200, body: { ok: true } };
}
