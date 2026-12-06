// GET/PUT /spaces/:spaceId/connectors/app-grants — per-bot app permissions for Connected apps →
// "Who can touch what".
//
// GET returns the Space's registered connections and the grant rows the caller may see: every
// business row, plus the caller's own personal rows (never another member's). PUT changes one cell.
// Business cells need Space owner/admin; a personal cell (personal: true) is always the caller's
// own, keyed by their user id, so nobody can set or read another member's personal grants. Because
// a missing row is today's behaviour and every level only restricts, a personal row can never
// broaden what a bot could already do. Setting read_write deletes the row (back to the default).
// Each change writes bot_app_grant_audit, as connector alias changes write connector_alias_audit.
//
// Registered after index.ts's `/spaces/:spaceId/connectors/*` requireInternalHmac, as a static
// sibling of /connectors/status and /connectors/directory (no new dynamic-then-static shape).
import { readBoundedRequestText, RequestBodyTooLargeError } from "@naelao/http";
import {
  BOT_APP_GRANT_LABELS,
  BOT_APP_GRANT_LEVELS,
  DEFAULT_BOT_APP_GRANT_LEVEL,
  canEditBotAppGrant,
  isBotAppGrantLevel,
  isValidBotAppKey,
  isValidBotProjectId,
  type BotAppGrantLevel,
} from "@naelao/types";
import type { Context, Hono } from "hono";
import { requireSpaceMembership, resolveEndUserSpaceRole, type SpaceRole } from "../space-auth.js";

export interface BotAppGrantRoutesEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
}

export const BOT_APP_GRANTS_PATH = "/spaces/:spaceId/connectors/app-grants";

interface Caller { tenantId: string; spaceId: string; userId: string; role: SpaceRole }

async function resolveCaller<T extends BotAppGrantRoutesEnv>(c: Context<{ Bindings: T }>): Promise<Caller | null> {
  const spaceId = c.req.param("spaceId") ?? "";
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  if (!spaceId || !tenantId) return null;
  const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id = ? AND tenant_id = ? AND status = 'active'")
    .bind(spaceId, tenantId).first<{ id: string }>();
  if (!space) return null;
  if (c.req.header("x-naelao-role") === "product_end_user") {
    const role = await resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, userId, tenantId);
    return role ? { tenantId, spaceId, userId, role } : null;
  }
  // A verified builder (tenant JWT, already checked by the router and the internal HMAC) owns every
  // Space under its tenant — the same pass-through requireSpaceMembership applies.
  return { tenantId, spaceId, userId, role: "owner" };
}

interface GrantRow { app_key: string; project_id: string; owner_user_id: string; level: string; updated_by: string; updated_at: string }

function projectGrant(row: GrantRow) {
  return {
    app_key: row.app_key,
    project_id: row.project_id,
    personal: row.owner_user_id !== "",
    level: isBotAppGrantLevel(row.level) ? row.level : "no_access",
    updated_at: row.updated_at,
  };
}

export function registerBotAppGrantRoutes<T extends BotAppGrantRoutesEnv>(app: Hono<{ Bindings: T }>): void {
  app.use(BOT_APP_GRANTS_PATH, requireSpaceMembership({ GET: "member", PUT: "member" }));

  app.get(BOT_APP_GRANTS_PATH, async (c) => {
    try {
      const who = await resolveCaller(c);
      if (!who) return c.json({ error_code: "forbidden", message: "A member of this Space is required" }, 403);
      const db = c.env.PLATFORM_DB;
      const apps = await db.prepare(
        "SELECT name, connector_provider, enabled FROM mcp_servers WHERE tenant_id = ? AND space_id = ? ORDER BY name",
      ).bind(who.tenantId, who.spaceId).all<{ name: string; connector_provider: string | null; enabled: number }>();
      const grants = await db.prepare(
        `SELECT app_key, project_id, owner_user_id, level, updated_by, updated_at FROM bot_app_grants
          WHERE tenant_id = ? AND space_id = ? AND (owner_user_id = '' OR owner_user_id = ?)`,
      ).bind(who.tenantId, who.spaceId, who.userId || "\u0000").all<GrantRow>();
      return c.json({
        levels: BOT_APP_GRANT_LEVELS.map((level) => ({ level, label: BOT_APP_GRANT_LABELS[level] })),
        default_level: DEFAULT_BOT_APP_GRANT_LEVEL,
        can_edit_business: canEditBotAppGrant({ personal: false, callerRole: who.role }),
        can_edit_personal: canEditBotAppGrant({ personal: true, callerRole: who.role }) && Boolean(who.userId),
        apps: (apps.results ?? []).map((row) => ({ key: row.name, provider: row.connector_provider ?? "direct", enabled: row.enabled === 1 })),
        grants: (grants.results ?? []).map(projectGrant),
      });
    } catch {
      return c.json({ error_code: "app_grants_unavailable" }, 503);
    }
  });

  app.put(BOT_APP_GRANTS_PATH, async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await readBoundedRequestText(c.req.raw, 4 * 1024));
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) return c.json({ error_code: "request_body_too_large" }, 413);
      return c.json({ error_code: "invalid_request_body" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error_code: "invalid_request_body" }, 400);
    const input = body as { app_key?: unknown; project_id?: unknown; level?: unknown; personal?: unknown };
    if (!isValidBotAppKey(input.app_key) || !isValidBotProjectId(input.project_id) || !isBotAppGrantLevel(input.level)
      || (input.personal !== undefined && typeof input.personal !== "boolean")) {
      return c.json({ error_code: "invalid_app_grant", message: "app_key, project_id and a valid level are required" }, 400);
    }
    const personal = input.personal === true;
    const appKey = input.app_key;
    const projectId = input.project_id;
    const level: BotAppGrantLevel = input.level;
    try {
      const who = await resolveCaller(c);
      if (!who) return c.json({ error_code: "forbidden", message: "A member of this Space is required" }, 403);
      if (personal && !who.userId) return c.json({ error_code: "forbidden", message: "Only the account's owner can change a personal connection" }, 403);
      if (!canEditBotAppGrant({ personal, callerRole: who.role })) {
        return c.json({ error_code: "forbidden", message: personal
          ? "Only the account's owner can change a personal connection"
          : "Only Space owners and admins can change what bots can do with business apps" }, 403);
      }
      const db = c.env.PLATFORM_DB;
      const connection = await db.prepare("SELECT id FROM mcp_servers WHERE tenant_id = ? AND space_id = ? AND name = ? LIMIT 1")
        .bind(who.tenantId, who.spaceId, appKey).first<{ id: string }>();
      if (!connection) return c.json({ error_code: "not_found", message: "That app is not connected in this Space" }, 404);
      const ownerUserId = personal ? who.userId : "";
      const previous = await db.prepare(
        `SELECT level FROM bot_app_grants WHERE tenant_id = ? AND space_id = ? AND app_key = ? AND owner_user_id = ? AND project_id = ?`,
      ).bind(who.tenantId, who.spaceId, appKey, ownerUserId, projectId).first<{ level: string }>();
      const previousLevel = previous?.level ?? null;
      const now = new Date().toISOString();
      const actor = who.userId || "builder";
      const write = level === DEFAULT_BOT_APP_GRANT_LEVEL
        ? db.prepare(`DELETE FROM bot_app_grants WHERE tenant_id = ? AND space_id = ? AND app_key = ? AND owner_user_id = ? AND project_id = ?`)
          .bind(who.tenantId, who.spaceId, appKey, ownerUserId, projectId)
        : db.prepare(
          `INSERT INTO bot_app_grants (tenant_id, space_id, app_key, owner_user_id, project_id, level, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(tenant_id, space_id, app_key, owner_user_id, project_id) DO UPDATE SET
             level = excluded.level, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        ).bind(who.tenantId, who.spaceId, appKey, ownerUserId, projectId, level, actor, now);
      const statements = [write];
      if ((previousLevel ?? DEFAULT_BOT_APP_GRANT_LEVEL) !== level) {
        statements.push(db.prepare(
          `INSERT INTO bot_app_grant_audit (id, tenant_id, space_id, app_key, owner_user_id, project_id, previous_level, level, actor_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), who.tenantId, who.spaceId, appKey, ownerUserId, projectId, previousLevel, level, actor, now));
      }
      await db.batch(statements);
      return c.json({ grant: { app_key: appKey, project_id: projectId, personal, level, updated_at: now } });
    } catch {
      return c.json({ error_code: "app_grants_unavailable" }, 503);
    }
  });
}
