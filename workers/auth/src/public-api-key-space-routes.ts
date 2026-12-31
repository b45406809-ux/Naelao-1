// 11.G7 the Space owner's keys (/spaces/:spaceId/api-keys), reached through the router with a signed identity.
// Same table and key format as /api-keys; a key created here is bound to one Space and optionally one bot.
import type { Context, Hono } from "hono";
import { badRequest, HttpError, unauthorized, verifyInternalRequest } from "@naelao/http";
import type { AuthEnv } from "./index.js";
import { generatePublicApiKey, normalizeScopes, rotatePublicApiKey } from "./public-api-keys.js";

export const PUBLIC_API_KEY_DEFAULT_DAILY_LIMIT = 10_000;
export const PUBLIC_API_KEY_DEFAULT_MINUTE_LIMIT = 60;

/** True while this person is a current, unerased owner of the Space in this tenant. */
export async function isLiveSpaceOwner(db: D1Database, tenantId: string, spaceId: string, endUserId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS ok FROM spaces s JOIN space_members m ON m.space_id = s.id
      WHERE s.id = ?1 AND s.tenant_id = ?2 AND s.status != 'deleted' AND m.end_user_id = ?3 AND m.role = 'owner' AND m.suspended_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM product_end_users p WHERE p.product_space_id = COALESCE(s.product_id, s.id)
          AND p.end_user_id = m.end_user_id AND (p.erasure_started_at IS NOT NULL OR p.deleted_at IS NOT NULL))`)
    .bind(spaceId, tenantId, endUserId).first();
  return Boolean(row);
}

async function requireSpaceOwner(c: Context<{ Bindings: AuthEnv }>) {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  if (!tenantId || !userId || !(await verifyInternalRequest(c.req.raw, tenantId, c.env.PLATFORM_SECRET))) throw unauthorized("Missing or invalid internal token");
  const spaceId = c.req.param("spaceId") ?? "";
  // Only the person signed in as the Space's owner: never an agent key or a service identity.
  if (c.req.header("x-naelao-role") !== "product_end_user" || !(await isLiveSpaceOwner(c.env.PLATFORM_DB, tenantId, spaceId, userId))) {
    throw new HttpError(403, "forbidden", "Only the Space owner can manage API keys");
  }
  return { tenantId, userId, spaceId };
}

function limit(value: unknown, name: string, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) throw badRequest(`${name} must be an integer from 1 to ${max}`);
  return value as number;
}

interface KeyRow {
  id: string; name: string; key_prefix: string; scopes_json: string; status: string; bot_id: string | null;
  daily_request_limit: number; per_minute_limit: number; created_at: string; revoked_at: string | null; used_today: number;
}

const notFound = () => Response.json({ error_code: "not_found", message: "No active key with that id." }, { status: 404 });

export function registerSpaceApiKeyRoutes(app: Hono<{ Bindings: AuthEnv }>): void {
  app.get("/spaces/:spaceId/api-keys", async (c) => {
    const { tenantId, spaceId } = await requireSpaceOwner(c);
    const rows = await c.env.PLATFORM_DB.prepare(`SELECT k.id, k.name, k.key_prefix, k.scopes_json, k.status, k.bot_id, k.daily_request_limit, k.per_minute_limit,
        k.created_at, k.revoked_at, COALESCE(u.request_count, 0) AS used_today
        FROM public_api_keys k LEFT JOIN public_api_key_usage u ON u.key_id = k.id AND u.usage_date = ?3
        WHERE k.tenant_id = ?1 AND k.space_id = ?2 ORDER BY k.created_at, k.id`)
      .bind(tenantId, spaceId, new Date().toISOString().slice(0, 10)).all<KeyRow>();
    return c.json({ keys: (rows.results ?? []).map(({ scopes_json, ...row }) => ({ ...row, scopes: JSON.parse(scopes_json) as unknown })) });
  });

  app.post("/spaces/:spaceId/api-keys", async (c) => {
    const { tenantId, userId, spaceId } = await requireSpaceOwner(c);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 120) throw badRequest("name must be 1 to 120 characters");
    const scopes = normalizeScopes(body.scopes);
    if (!scopes) throw badRequest("scopes must be a non-empty list of catalogued scopes");
    const botId = body.bot_id === undefined || body.bot_id === null ? null : body.bot_id;
    if (botId !== null && (typeof botId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(botId))) throw badRequest("bot_id is invalid");
    const daily = limit(body.daily_request_limit, "daily_request_limit", PUBLIC_API_KEY_DEFAULT_DAILY_LIMIT, 1_000_000);
    const minute = limit(body.per_minute_limit, "per_minute_limit", PUBLIC_API_KEY_DEFAULT_MINUTE_LIMIT, 600);
    const key = await generatePublicApiKey();
    await c.env.PLATFORM_DB.prepare(`INSERT INTO public_api_keys (id, tenant_id, created_by, name, key_prefix, key_hash, scopes_json, status, daily_request_limit, per_minute_limit, space_id, bot_id, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?9, ?10, ?11, ?12)`)
      .bind(key.keyId, tenantId, userId, name, key.keyPrefix, key.keyHash, JSON.stringify(scopes), daily, minute, spaceId, botId, new Date().toISOString()).run();
    return c.json({ id: key.keyId, name, key_prefix: key.keyPrefix, scopes, bot_id: botId, daily_request_limit: daily, per_minute_limit: minute, plaintext: key.plaintext }, 201);
  });

  // Rotation keeps the key id, so its limits, usage and chats carry over; the old secret stops at once.
  app.post("/spaces/:spaceId/api-keys/:keyId/rotate", async (c) => {
    const { tenantId, userId, spaceId } = await requireSpaceOwner(c);
    const key = await rotatePublicApiKey(c.req.param("keyId"));
    const changed = await c.env.PLATFORM_DB.prepare(`UPDATE public_api_keys SET key_hash = ?1, created_by = ?2 WHERE id = ?3 AND tenant_id = ?4 AND space_id = ?5 AND status = 'active'`)
      .bind(key.keyHash, userId, key.keyId, tenantId, spaceId).run();
    if (!changed.meta.changes) return notFound();
    return c.json({ id: key.keyId, plaintext: key.plaintext });
  });

  app.delete("/spaces/:spaceId/api-keys/:keyId", async (c) => {
    const { tenantId, spaceId } = await requireSpaceOwner(c);
    const changed = await c.env.PLATFORM_DB.prepare(`UPDATE public_api_keys SET status = 'revoked', revoked_at = ?1 WHERE id = ?2 AND tenant_id = ?3 AND space_id = ?4 AND status = 'active'`)
      .bind(new Date().toISOString(), c.req.param("keyId"), tenantId, spaceId).run();
    return changed.meta.changes ? c.json({ revoked: true }) : notFound();
  });

  app.get("/spaces/:spaceId/api-keys/:keyId/usage", async (c) => {
    const { tenantId, spaceId } = await requireSpaceOwner(c);
    const keyId = c.req.param("keyId");
    const key = await c.env.PLATFORM_DB.prepare("SELECT id FROM public_api_keys WHERE id = ?1 AND tenant_id = ?2 AND space_id = ?3").bind(keyId, tenantId, spaceId).first();
    if (!key) return notFound();
    const days = await c.env.PLATFORM_DB.prepare("SELECT usage_date, request_count FROM public_api_key_usage WHERE key_id = ?1 AND tenant_id = ?2 ORDER BY usage_date DESC LIMIT 30")
      .bind(keyId, tenantId).all<{ usage_date: string; request_count: number }>();
    return c.json({ key_id: keyId, days: days.results ?? [] });
  });
}
