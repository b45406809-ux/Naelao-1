/** D12.M8: the public side of the website chat. A visitor has no Naelao account, so everything here is
 *  anonymous: the widget must be switched on, the page's origin must be on the Space's list, and the
 *  visitor gets a short-lived token bound to that origin. Messages then go down the same customer path as
 *  any other channel (installed handler only, moderation, project caps); this file adds the limits an
 *  anonymous page needs. The origin check stops other websites, not scripts, so the limits are the backstop. */
import { Hono, type Context } from "hono";

export const WIDGET_LIMITS = { textChars: 2_000, sessionsPerIpMinute: 20, messagesPerIpMinute: 12,
  messagesPerVisitorMinute: 6, messagesPerWidgetDay: 200, tokenSeconds: 3_600, renewableSeconds: 30 * 86_400 } as const;

export interface WidgetRow { space_id: string; tenant_id: string; public_id: string; allowed_origins: string }
export interface WidgetInbound { spaceId: string; tenantId: string; visitorId: string; messageId: string; text: string }
export interface WidgetDeps {
  /** Hands the message to the Space's customer channel path. */
  deliver(c: Context, widget: WidgetRow, inbound: WidgetInbound): Promise<Response>;
  /** This visitor's own conversation after `after` (ms). */
  list(c: Context, widget: WidgetRow, visitorId: string, after: number): Promise<Response>;
}
type WidgetEnv = { PLATFORM_DB: D1Database; PLATFORM_SECRET: string };

/** `https://example.com` form, or null. Plain http is accepted only for localhost. */
export function normalizeOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 253) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  return url.origin;
}

const encoder = new TextEncoder();
const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
const hmacKey = (secret: string) => crypto.subtle.importKey("raw", encoder.encode(`website-widget:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

interface VisitorClaims { w: string; v: string; o: string; exp: number }
export async function signVisitorToken(secret: string, claims: VisitorClaims): Promise<string> {
  const body = b64(encoder.encode(JSON.stringify(claims)));
  return `${body}.${b64(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(body)))}`;
}
/** The claims when the signature, widget and origin match and the token is no older than `graceSeconds` past expiry. */
export async function readVisitorToken(secret: string, token: string, widget: string, origin: string, graceSeconds = 0): Promise<VisitorClaims | null> {
  const [body, signature] = token.split(".");
  if (!body || !signature || token.length > 2_000) return null;
  try {
    if (!await crypto.subtle.verify("HMAC", await hmacKey(secret), unb64(signature), encoder.encode(body))) return null;
    const claims = JSON.parse(new TextDecoder().decode(unb64(body))) as VisitorClaims;
    return claims.w === widget && claims.o === origin && claims.exp + graceSeconds > Date.now() / 1000 ? claims : null;
  } catch { return null; }
}

/** Counts one use of a window and says whether it is still within the limit. */
async function within(db: D1Database, spaceId: string, bucket: string, limit: number, windowSeconds: number): Promise<boolean> {
  const window = Math.floor(Date.now() / 1000 / windowSeconds);
  const row = await db.prepare(`INSERT INTO website_widget_usage (space_id, bucket, count, expires_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (space_id, bucket) DO UPDATE SET count = count + 1 RETURNING count`)
    .bind(spaceId, `${bucket}:${window}`, (window + 2) * windowSeconds).first<{ count: number }>();
  return !!row && row.count <= limit;
}

const hashed = async (value: string) => b64(await crypto.subtle.digest("SHA-256", encoder.encode(value))).slice(0, 24);

export function websiteWidgetRoutes(deps: WidgetDeps): Hono<{ Bindings: WidgetEnv }> {
  const app = new Hono<{ Bindings: WidgetEnv }>();

  /** The widget for this id when it is switched on and the calling page is allowed; otherwise the refusal. */
  async function admit(c: Context<{ Bindings: WidgetEnv }>): Promise<{ widget: WidgetRow; origin: string } | Response> {
    const widget = await c.env.PLATFORM_DB.prepare(`SELECT w.space_id, w.tenant_id, w.public_id, w.allowed_origins FROM website_widgets w
      JOIN channel_links l ON l.space_id = w.space_id AND l.tenant_id = w.tenant_id AND l.channel = 'website' AND l.enabled = 1
      JOIN spaces s ON s.id = w.space_id AND s.tenant_id = w.tenant_id AND s.status = 'active'
      JOIN orgs o ON o.id = w.tenant_id AND o.status = 'active'
      WHERE w.public_id = ?`).bind(c.req.param("publicId") ?? "").first<WidgetRow>();
    if (!widget) return c.json({ error_code: "widget_unavailable" }, 404);
    const origin = normalizeOrigin(c.req.header("origin"));
    if (!origin || !(JSON.parse(widget.allowed_origins) as string[]).includes(origin)) return c.json({ error_code: "origin_not_allowed" }, 403);
    c.header("access-control-allow-origin", origin);
    c.header("vary", "Origin");
    return { widget, origin };
  }
  const ipKey = async (c: Context) => `ip:${await hashed(c.req.header("cf-connecting-ip") ?? "unknown")}`;
  const bearer = (c: Context) => c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const tooMany = (c: Context) => c.json({ error_code: "rate_limited", message: "Too many messages. Try again shortly." }, 429);

  app.options("/widget/:publicId/*", async c => {
    const allowed = await admit(c);
    if (allowed instanceof Response) return allowed;
    c.header("access-control-allow-methods", "GET, POST, OPTIONS");
    c.header("access-control-allow-headers", "content-type, authorization");
    c.header("access-control-max-age", "600");
    return c.body(null, 204);
  });

  app.post("/widget/:publicId/session", async c => {
    const allowed = await admit(c);
    if (allowed instanceof Response) return allowed;
    const { widget, origin } = allowed;
    if (!await within(c.env.PLATFORM_DB, widget.space_id, `session:${await ipKey(c)}`, WIDGET_LIMITS.sessionsPerIpMinute, 60)) return tooMany(c);
    // A returning visitor keeps their conversation by presenting the old token, even after it has expired.
    const previous = await readVisitorToken(c.env.PLATFORM_SECRET, bearer(c), widget.public_id, origin, WIDGET_LIMITS.renewableSeconds);
    const claims = { w: widget.public_id, o: origin, v: previous?.v ?? crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + WIDGET_LIMITS.tokenSeconds };
    c.header("cache-control", "no-store");
    return c.json({ token: await signVisitorToken(c.env.PLATFORM_SECRET, claims), expires_at: claims.exp });
  });

  app.post("/widget/:publicId/messages", async c => {
    const allowed = await admit(c);
    if (allowed instanceof Response) return allowed;
    const { widget, origin } = allowed;
    const visitor = await readVisitorToken(c.env.PLATFORM_SECRET, bearer(c), widget.public_id, origin);
    if (!visitor) return c.json({ error_code: "visitor_token_invalid" }, 401);
    if (Number(c.req.header("content-length") ?? 0) > 16_384) return c.json({ error_code: "message_too_long" }, 413);
    const body = await c.req.json<{ text?: unknown; id?: unknown }>().catch(() => ({} as { text?: unknown; id?: unknown }));
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > WIDGET_LIMITS.textChars) return c.json({ error_code: text ? "message_too_long" : "message_required" }, 400);
    const messageId = typeof body.id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.id) ? body.id : crypto.randomUUID();
    const db = c.env.PLATFORM_DB, space = widget.space_id;
    if (!await within(db, space, `send:${await ipKey(c)}`, WIDGET_LIMITS.messagesPerIpMinute, 60)) return tooMany(c);
    if (!await within(db, space, `visitor:${visitor.v}`, WIDGET_LIMITS.messagesPerVisitorMinute, 60)) return tooMany(c);
    // The daily cap is what bounds cost when someone keeps taking new visitor identities.
    if (!await within(db, space, "day", WIDGET_LIMITS.messagesPerWidgetDay, 86_400))
      return c.json({ error_code: "widget_daily_limit", message: "This chat has reached today's limit." }, 429);
    await db.prepare("DELETE FROM website_widget_usage WHERE expires_at < ?").bind(Math.floor(Date.now() / 1000)).run().catch(() => undefined);
    const delivered = await deps.deliver(c, widget, { spaceId: space, tenantId: widget.tenant_id, visitorId: visitor.v, messageId, text });
    return delivered.ok ? c.json({ accepted: true, id: messageId }, 202) : c.json({ error_code: "widget_unavailable" }, 503);
  });

  app.get("/widget/:publicId/messages", async c => {
    const allowed = await admit(c);
    if (allowed instanceof Response) return allowed;
    const { widget, origin } = allowed;
    const visitor = await readVisitorToken(c.env.PLATFORM_SECRET, bearer(c), widget.public_id, origin);
    if (!visitor) return c.json({ error_code: "visitor_token_invalid" }, 401);
    const after = Number(c.req.query("after") ?? 0);
    const response = await deps.list(c, widget, visitor.v, Number.isFinite(after) && after > 0 ? after : 0);
    if (!response.ok) return c.json({ error_code: "widget_unavailable" }, 503);
    c.header("cache-control", "no-store");
    return c.json(await response.json());
  });

  return app;
}
