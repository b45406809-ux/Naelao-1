import { Hono, type Context } from "hono";
import { DESK_COOKIE, readDeskSession, readBoundedRequestText, type DeskSession, verifyInternalRequest } from "@naelao/http";
interface Env { PLATFORM_DB: D1Database; PLATFORM_SECRET: string; PRODUCT_SHELL_URL?: string; TELEGRAM_BOT_USERNAME?: string; WHATSAPP_PHONE_NUMBER?: string }
interface Broker {
  verifyContact(env: Env, spaceId: string, tenantId: string, channel: string, contact: string): Promise<string | null>;
  openSession(env: Env, spaceId: string, userId: string): Promise<{ token: string; expiresAt: string; productId: string; slug: string } | null>;
  verifySession(env: Env, session: DeskSession): Promise<boolean>;
  revokeSession(env: Env, session: DeskSession): Promise<void>;
}
async function digest(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(b => b.toString(16).padStart(2, "0")).join("");
}
/** What the owner is shown before approving: coarse enough to store, specific enough to recognise. */
export function requesterLabel(userAgent: string, country: string): string {
  const browser = /Edg\//.test(userAgent) ? "Edge" : /OPR\//.test(userAgent) ? "Opera" : /Firefox\//.test(userAgent) ? "Firefox"
    : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : "an unknown browser";
  const system = /Windows/.test(userAgent) ? "Windows" : /iPhone|iPad/.test(userAgent) ? "iPhone or iPad" : /Android/.test(userAgent) ? "Android"
    : /Mac OS X/.test(userAgent) ? "macOS" : /Linux/.test(userAgent) ? "Linux" : "an unknown system";
  return `${browser} on ${system}${/^[A-Z]{2}$/.test(country) && country !== "XX" ? `, from ${country}` : ""}`;
}
/** A pairing counts while its channel is on, or while it belongs to a bot's own connected Telegram ('<bot>:<chat>'). */
const PAIRING_LIVE = `(EXISTS (SELECT 1 FROM channel_links l WHERE l.space_id = p.space_id AND l.tenant_id = p.tenant_id AND l.channel = p.channel AND l.enabled = 1)
  OR EXISTS (SELECT 1 FROM bot_telegram_connections b WHERE b.space_id = p.space_id AND b.tenant_id = p.tenant_id AND p.channel = 'telegram' AND p.external_id LIKE b.bot_id || ':%'))`;

/**
 * The owner or admin whose one-time pairing link this chat account redeemed, if they still hold that role. Only
 * a signed-in Space admin can create the link, so redeeming it is what proves the phone is theirs. Turning the
 * channel off withdraws it (the pairing row itself is kept).
 */
export async function pairedAdminContact(
  db: D1Database, roleOf: (userId: string) => Promise<string | null>, spaceId: string, tenantId: string, channel: string, contact: string,
): Promise<string | null> {
  const paired = await db.prepare(`SELECT p.paired_by FROM channel_pairings p
     WHERE p.channel = ? AND p.external_id = ? AND p.space_id = ? AND p.tenant_id = ? AND ${PAIRING_LIVE}`)
    .bind(channel, contact, spaceId, tenantId).first<{ paired_by: string | null }>();
  if (!paired?.paired_by) return null;
  const role = await roleOf(paired.paired_by);
  return role === "owner" || role === "admin" ? paired.paired_by : null;
}
/** A person who pressed the button gets a sentence; a program gets the error code. */
function redeemRefused(c: Context, code: string, status: 400 | 410) {
  if (!c.req.header("accept")?.includes("text/html")) return c.json({ error_code: code }, status);
  c.header("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  return c.html(`<!doctype html><meta name="viewport" content="width=device-width"><title>Sign-in expired</title><h1>This sign-in expired</h1><p>Go back, reload the page and start again.</p>`, status);
}
/** Every paired chat account that stands for a current owner or admin: where the bot can reach them. */
export async function pairedAdminContacts(
  db: D1Database, roleOf: (userId: string) => Promise<string | null>, spaceId: string, tenantId: string,
): Promise<Array<{ user_id: string; channel: string; contact_id: string; project_id: string | null }>> {
  const { results } = await db.prepare(`SELECT p.channel, p.external_id, p.paired_by, p.project_id FROM channel_pairings p
     WHERE p.space_id = ? AND p.tenant_id = ? AND p.channel IN ('telegram','whatsapp') AND ${PAIRING_LIVE} LIMIT 50`)
    .bind(spaceId, tenantId).all<{ channel: string; external_id: string; paired_by: string | null; project_id: string | null }>();
  const contacts: Array<{ user_id: string; channel: string; contact_id: string; project_id: string | null }> = [];
  for (const row of results) {
    const role = row.paired_by ? await roleOf(row.paired_by) : null;
    if (role === "owner" || role === "admin") contacts.push({ user_id: row.paired_by!, channel: row.channel, contact_id: row.external_id, project_id: row.project_id ?? null });
  }
  return contacts;
}
async function productOf(env: Env, spaceId: string, tenantId: string): Promise<string> {
  const space = await env.PLATFORM_DB.prepare("SELECT product_id FROM spaces WHERE id = ? AND tenant_id = ?").bind(spaceId, tenantId).first<{ product_id: string | null }>();
  return space?.product_id ?? spaceId;
}
async function insertTicket(env: Env, tokenHash: string, tenantId: string, body: { spaceId: string; projectId?: string; destination?: string }, userId: string, expiresAt: number): Promise<void> {
  await env.PLATFORM_DB.prepare("DELETE FROM desk_drop_tickets WHERE expires_at <= ?").bind(Date.now()).run();
  await env.PLATFORM_DB.prepare("INSERT INTO desk_drop_tickets (token_hash, tenant_id, space_id, user_id, project_id, expires_at, destination) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(tokenHash, tenantId, body.spaceId, userId, body.projectId ?? null, expiresAt, body.destination === "approvals" ? "approvals" : "dashboard").run();
}
/** D15.M5.1 per-product cap: bounds waiting sign-ins without letting one caller's limit stop everyone. */
const CHALLENGES_PER_PRODUCT_PER_MINUTE = 120;
export function registerDeskDropRoutes<T extends Env>(app: Hono<{ Bindings: T }>, broker: Broker) {
  const challengeCookie = "__Host-naelao-desk-challenge";
  const readChallengeProof = (cookie: string | undefined) => cookie?.split(";").map(v => v.trim()).find(v => v.startsWith(`${challengeCookie}=`))?.slice(challengeCookie.length + 1);
  app.post("/desk-drop/challenge", async c => {
    let productId: unknown;
    try { productId = (JSON.parse(await readBoundedRequestText(c.req.raw, 1024)) as { productId?: unknown }).productId; }
    catch (error) { return c.json({ error_code: error instanceof Error && error.name === "RequestBodyTooLargeError" ? "payload_too_large" : "bad_request" }, error instanceof Error && error.name === "RequestBodyTooLargeError" ? 413 : 400); }
    if (typeof productId !== "string" || !productId) return c.json({ error_code: "bad_request" }, 400);
    const product = await c.env.PLATFORM_DB.prepare("SELECT id FROM products WHERE id = ? AND status = 'active'").bind(productId).first();
    if (!product) return c.json({ error_code: "not_found" }, 404);
    const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
    const proof = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("");
    await c.env.PLATFORM_DB.prepare("DELETE FROM desk_drop_challenges WHERE expires_at <= ?").bind(Date.now()).run();
    // A challenge lives 90s, so more than 30s left means it was created in the last minute.
    const recent = await c.env.PLATFORM_DB.prepare("SELECT COUNT(*) AS count FROM desk_drop_challenges WHERE product_id = ? AND expires_at > ?")
      .bind(productId, Date.now() + 30_000).first<{ count: number }>();
    if ((recent?.count ?? 0) >= CHALLENGES_PER_PRODUCT_PER_MINUTE) return c.json({ error_code: "rate_limited" }, 429);
    await c.env.PLATFORM_DB.prepare("INSERT INTO desk_drop_challenges (id, proof_hash, product_id, expires_at, requester_label) VALUES (?, ?, ?, ?, ?)")
      .bind(id, await digest(proof), productId, Date.now() + 90_000, requesterLabel(c.req.header("user-agent") ?? "", c.req.header("cf-ipcountry") ?? "")).run();
    c.header("Set-Cookie", `${challengeCookie}=${proof}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=180`);
    c.header("Cache-Control", "no-store");
    const command = `desktop dd_${id}`;
    const links: Array<{ channel: string; url: string }> = [];
    if (c.env.WHATSAPP_PHONE_NUMBER && /^[+\d]+$/.test(c.env.WHATSAPP_PHONE_NUMBER)) links.push({ channel: "WhatsApp", url: `https://wa.me/${c.env.WHATSAPP_PHONE_NUMBER.replace(/\D/g, "")}?text=${encodeURIComponent(command)}` });
    if (c.env.TELEGRAM_BOT_USERNAME && /^\w+$/.test(c.env.TELEGRAM_BOT_USERNAME)) links.push({ channel: "Telegram", url: `https://t.me/${c.env.TELEGRAM_BOT_USERNAME}?start=dd_${id}` });
    return c.json({ command, links, expires_in_seconds: 90 });
  });
  app.get("/desk-drop/status", async c => {
    const proof = readChallengeProof(c.req.header("cookie"));
    if (!proof || !/^[a-f0-9]{64}$/.test(proof)) return c.json({ ready: false }, 401);
    const ticket = await c.env.PLATFORM_DB.prepare("SELECT token_hash FROM desk_drop_tickets WHERE token_hash = ? AND expires_at > ?").bind(await digest(proof), Date.now()).first();
    c.header("Cache-Control", "no-store"); return c.json({ ready: !!ticket });
  });
  app.post("/internal/desk-drop/issue", async c => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId || !await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET)) return c.json({ error_code: "forbidden" }, 403);
    const body = await c.req.json<{ spaceId: string; channel: string; contact: string; projectId?: string; challengeId?: string; destination?: string }>();
    if (!["whatsapp", "telegram"].includes(body.channel) || !body.spaceId || !body.contact) return c.json({ error_code: "bad_request" }, 400);
    const userId = await broker.verifyContact(c.env, body.spaceId, tenantId, body.channel, body.contact);
    if (!userId) return c.json({ error_code: "verified_executive_required" }, 403);
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("");
    // A scanned challenge came from a browser that may not be the owner's, so it only waits for their YES.
    if (body.challengeId) {
      const pending = await c.env.PLATFORM_DB.prepare("UPDATE desk_drop_challenges SET confirm_contact_hash = ? WHERE id = ? AND product_id = ? AND expires_at > ? AND confirm_contact_hash IS NULL RETURNING requester_label")
        .bind(await digest(`${body.channel}:${body.contact}`), body.challengeId, await productOf(c.env, body.spaceId, tenantId), Date.now()).first<{ requester_label: string | null }>();
      if (!pending) return c.json({ error_code: "expired_or_used_challenge" }, 410);
      return c.json({ confirm_required: true, requester: pending.requester_label ?? "an unknown device" }, 202);
    }
    await insertTicket(c.env, await digest(token), tenantId, body, userId, Date.now() + 90_000);
    return c.json({ token, expires_in_seconds: 90 }, 201);
  });
  app.post("/internal/desk-drop/confirm", async c => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId || !await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET)) return c.json({ error_code: "forbidden" }, 403);
    const body = await c.req.json<{ spaceId: string; channel: string; contact: string; projectId?: string; approve?: unknown }>();
    if (!["whatsapp", "telegram"].includes(body.channel) || !body.spaceId || !body.contact || typeof body.approve !== "boolean") return c.json({ error_code: "bad_request" }, 400);
    // DELETE RETURNING: one answer per challenge, whether it is yes or no.
    const challenge = await c.env.PLATFORM_DB.prepare("DELETE FROM desk_drop_challenges WHERE id = (SELECT id FROM desk_drop_challenges WHERE confirm_contact_hash = ? AND product_id = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1) RETURNING proof_hash, expires_at")
      .bind(await digest(`${body.channel}:${body.contact}`), await productOf(c.env, body.spaceId, tenantId), Date.now()).first<{ proof_hash: string; expires_at: number }>();
    if (!challenge) return c.json({ error_code: "no_pending_challenge" }, 404);
    if (!body.approve) return c.json({ rejected: true }, 200);
    const userId = await broker.verifyContact(c.env, body.spaceId, tenantId, body.channel, body.contact);
    if (!userId) return c.json({ error_code: "verified_executive_required" }, 403);
    // The approval had 90 s; opening the browser gets its own 90 s, or a late YES leaves no time to switch back.
    await insertTicket(c.env, challenge.proof_hash, tenantId, body, userId, Date.now() + 90_000);
    return c.json({ browser_ready: true }, 201);
  });
  // Link preview bots must not burn a ticket or establish a session. Redemption requires a click.
  app.get("/desk-drop/redeem", c => {
    const token = c.req.query("token") ?? "";
    if (!/^[a-f0-9]{64}$/.test(token)) return c.text("Invalid desktop link", 400);
    if (!c.env.PRODUCT_SHELL_URL) return c.text("Workspace link is not configured", 503);
    const shell = new URL(c.env.PRODUCT_SHELL_URL);
    if (shell.protocol !== "https:") return c.text("Secure workspace link required", 503);
    c.header("Cache-Control", "no-store"); c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", `default-src 'none'; form-action ${shell.origin}; base-uri 'none'; frame-ancestors 'none'`);
    return c.html(`<!doctype html><title>Open Naelao</title><h1>Open your workspace</h1><form method="POST" action="${shell.origin}/api/naelao/v1/desk-drop/redeem"><input type="hidden" name="token" value="${token}"><button>Open canvas</button></form>`);
  });
  app.post("/desk-drop/redeem", async c => {
    const body = await c.req.parseBody(); const token = body.token ?? readChallengeProof(c.req.header("cookie"));
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return redeemRefused(c, "invalid_ticket", 400);
    // DELETE RETURNING is one atomic D1 statement, so concurrent/replayed redemption cannot win twice.
    const ticket = await c.env.PLATFORM_DB.prepare("DELETE FROM desk_drop_tickets WHERE token_hash = ? AND expires_at > ? RETURNING space_id, user_id, project_id, destination")
      .bind(await digest(token), Date.now()).first<{ space_id: string; user_id: string; project_id: string | null; destination: string }>();
    if (!ticket) return redeemRefused(c, "expired_or_used_ticket", 410);
    if (!c.env.PRODUCT_SHELL_URL) return c.json({ error_code: "shell_unconfigured" }, 503);
    const base = new URL(c.env.PRODUCT_SHELL_URL);
    if (base.protocol !== "https:") return c.json({ error_code: "secure_shell_required" }, 503);
    const session = await broker.openSession(c.env, ticket.space_id, ticket.user_id);
    if (!session) return c.json({ error_code: "membership_revoked" }, 403);
    const cookie: DeskSession = { token: session.token, userId: ticket.user_id, productId: session.productId, spaceId: ticket.space_id, expiresAt: session.expiresAt };
    c.header("Set-Cookie", `${DESK_COOKIE}=${btoa(JSON.stringify(cookie))}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=86400`);
    c.header("Cache-Control", "no-store"); c.header("Referrer-Policy", "no-referrer");
    return c.redirect(`${base.origin}/p/${encodeURIComponent(session.slug)}/${ticket.project_id ? `projects/${encodeURIComponent(ticket.project_id)}` : ticket.destination}`, 303);
  });
  app.get("/desk-drop/session", async c => {
    const session = readDeskSession(c.req.header("cookie"));
    c.header("Cache-Control", "no-store");
    if (!session || c.req.query("productId") !== session.productId || !await broker.verifySession(c.env, session)) return c.json({ error_code: "unauthorized" }, 401);
    return c.json({ end_user_id: session.userId, session_token: "cookie", expires_at: session.expiresAt, space_id: session.spaceId });
  });
  app.post("/desk-drop/logout", async c => {
    const session = readDeskSession(c.req.header("cookie"));
    if (session) await broker.revokeSession(c.env, session);
    c.header("Set-Cookie", `${DESK_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0`); return c.json({ ok: true });
  });
}
