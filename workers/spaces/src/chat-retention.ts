// Per-Space chat-history retention ("Keep chat history" in Settings › Privacy and data).
//
// GET/PUT /spaces/:spaceId/chat-retention — owner/admin only. `retention_days` is 30, 90 or 365,
// or null for "forever". Forever is the default (no row), so every existing Space keeps all chat
// history until an owner/admin picks a window.
//
// Enforcement: the Spaces Worker's scheduled handler calls `sweepChatRetention`, which picks a
// bounded, fairly ordered batch of Spaces with a window and asks each SpaceDO to delete one
// bounded batch of older messages (see do/chat-retention-sweep.ts). A Space with more to delete
// stays due and continues on the next tick; a finished Space is not swept again for a day.

import type { Context, Hono } from "hono";
import { mintInternalToken, requireInternalHmac, signInternalRequest } from "@naelao/http";
import { getDOName } from "@naelao/crypto";
import type { Env } from "./index.js";
import { resolveEndUserSpaceRole } from "./space-auth.js";
import { traced } from "@naelao/tracing";

export const CHAT_RETENTION_DAYS = [30, 90, 365] as const;
export type ChatRetentionDays = (typeof CHAT_RETENTION_DAYS)[number];

/** Returns the parsed value, or `undefined` when the input is not an accepted choice. */
export function parseChatRetentionDays(value: unknown): ChatRetentionDays | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && (CHAT_RETENTION_DAYS as readonly number[]).includes(value)
    ? value as ChatRetentionDays
    : undefined;
}

const PATH = "/spaces/:spaceId/chat-retention";

async function ownerOrAdmin(c: Context<{ Bindings: Env }>, spaceId: string) {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  if (!tenantId || !userId) return null;
  const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id=? AND tenant_id=? AND status!='deleted'")
    .bind(spaceId, tenantId).first<{ id: string }>();
  if (!space) return null;
  const callerRole = c.req.header("x-naelao-role") ?? "";
  if (callerRole === "product_end_user") {
    const role = await resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, userId, tenantId);
    if (role !== "owner" && role !== "admin") return null;
  } else if (callerRole !== "owner" && callerRole !== "admin") {
    return null;
  }
  return { tenantId, userId, actorType: callerRole === "product_end_user" ? "product_end_user" : "builder" };
}

export function registerChatRetentionRoutes(app: Hono<{ Bindings: Env }>) {
  app.use(PATH, requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET));
  app.get(PATH, async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = await ownerOrAdmin(c, spaceId);
    if (!scope) return c.json({ error_code: "owner_or_admin_required" }, 403);
    const row = await c.env.PLATFORM_DB.prepare(
      "SELECT retention_days,updated_at,last_swept_at FROM space_chat_retention WHERE space_id=? AND tenant_id=?"
    ).bind(spaceId, scope.tenantId).first<{ retention_days: number | null; updated_at: string; last_swept_at: string | null }>();
    return c.json({
      retention_days: row?.retention_days ?? null,
      updated_at: row?.updated_at ?? null,
      last_swept_at: row?.last_swept_at ?? null,
      choices: [...CHAT_RETENTION_DAYS, null],
    }, 200, { "cache-control": "private, no-store" });
  });
  app.put(PATH, async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = await ownerOrAdmin(c, spaceId);
    if (!scope) return c.json({ error_code: "owner_or_admin_required" }, 403);
    const body = await c.req.json<{ retention_days?: unknown }>().catch(() => null);
    const days = body && "retention_days" in body ? parseChatRetentionDays(body.retention_days) : undefined;
    if (days === undefined) return c.json({ error_code: "invalid_retention_days", message: "retention_days must be 30, 90, 365 or null" }, 400);
    const now = new Date().toISOString();
    const db = c.env.PLATFORM_DB;
    await db.batch([
      // Changing the window makes the Space due again so a shorter window applies promptly.
      db.prepare(
        `INSERT INTO space_chat_retention (space_id,tenant_id,retention_days,updated_by,updated_at,sweep_attempted_at,last_swept_at)
         VALUES (?,?,?,?,?,NULL,NULL)
         ON CONFLICT(space_id) DO UPDATE SET retention_days=excluded.retention_days,updated_by=excluded.updated_by,
           updated_at=excluded.updated_at,last_swept_at=NULL
         WHERE space_chat_retention.tenant_id=excluded.tenant_id`
      ).bind(spaceId, scope.tenantId, days, scope.userId, now),
      db.prepare(
        `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
         VALUES (?,?,?,?,'space_chat_retention_changed','space',?,?,?)`
      ).bind(crypto.randomUUID(), scope.tenantId, scope.userId, scope.actorType, spaceId, JSON.stringify({ retention_days: days }), now),
    ]);
    return c.json({ retention_days: days, updated_at: now });
  });
}

export const CHAT_RETENTION_SPACES_PER_TICK = 10;
export const CHAT_RETENTION_MESSAGES_PER_BATCH = 500;

type SweepEnv = Pick<Env, "PLATFORM_DB" | "PLATFORM_SECRET" | "SPACE_DO">;

export interface ChatRetentionSweepResult { spaces: number; deleted: number; failed: number }

/** One bounded retention pass across Spaces that chose a window. Safe to run on every cron tick. */
export async function sweepChatRetention(env: SweepEnv, now = new Date()): Promise<ChatRetentionSweepResult> {
  const nowIso = now.toISOString();
  const dueBefore = new Date(now.getTime() - 86_400_000).toISOString();
  const due = await env.PLATFORM_DB.prepare(
    `SELECT r.space_id,r.tenant_id,r.retention_days FROM space_chat_retention r
       JOIN spaces s ON s.id=r.space_id AND s.tenant_id=r.tenant_id AND s.status='active'
      WHERE r.retention_days IS NOT NULL AND (r.last_swept_at IS NULL OR r.last_swept_at<?)
      ORDER BY COALESCE(r.sweep_attempted_at,'') ASC, r.space_id ASC LIMIT ?`
  ).bind(dueBefore, CHAT_RETENTION_SPACES_PER_TICK).all<{ space_id: string; tenant_id: string; retention_days: number }>();
  const result: ChatRetentionSweepResult = { spaces: 0, deleted: 0, failed: 0 };
  for (const row of due.results ?? []) {
    const days = parseChatRetentionDays(row.retention_days);
    if (!days) continue;
    result.spaces++;
    // Record the attempt first so a failing Space cannot pin the head of the queue.
    await env.PLATFORM_DB.prepare("UPDATE space_chat_retention SET sweep_attempted_at=? WHERE space_id=? AND tenant_id=?")
      .bind(nowIso, row.space_id, row.tenant_id).run();
    try {
      const stub = env.SPACE_DO.get(env.SPACE_DO.idFromName(await getDOName("space", row.space_id, row.tenant_id, env.PLATFORM_SECRET)));
      const response = await traced(stub).fetch(await signInternalRequest(new Request("http://space/internal/chat-retention-sweep", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-naelao-tenant-id": row.tenant_id,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, row.tenant_id),
        },
        body: JSON.stringify({ tenant_id: row.tenant_id, space_id: row.space_id, retention_days: days, limit: CHAT_RETENTION_MESSAGES_PER_BATCH }),
      }), env.PLATFORM_SECRET));
      if (!response.ok) { result.failed++; continue; }
      const outcome = await response.json<{ deleted?: number; more?: boolean }>();
      result.deleted += Number(outcome.deleted ?? 0);
      if (!outcome.more) {
        await env.PLATFORM_DB.prepare(
          "UPDATE space_chat_retention SET last_swept_at=? WHERE space_id=? AND tenant_id=? AND retention_days=?"
        ).bind(nowIso, row.space_id, row.tenant_id, days).run();
      }
    } catch (error) {
      result.failed++;
      console.warn("[chat-retention] sweep failed", error instanceof Error ? error.name : "unknown");
    }
  }
  return result;
}
