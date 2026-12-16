// D02.M2.8 Space ownership transfer: a two-step offer and accept.
//  - POST   /spaces/:spaceId/ownership-transfers                       owner offers ownership to an active member
//  - GET    /spaces/:spaceId/ownership-transfers                       owner or admin lists pending offers
//  - POST   /spaces/:spaceId/ownership-transfers/:transferId/accept    the offered member accepts
//  - POST   /spaces/:spaceId/ownership-transfers/:transferId/cancel    the offering owner cancels
// An offer expires 7 days after it is made. Accepting makes the offeree an owner and demotes the
// offering owner to admin in one D1 batch; the offering owner must still be an active owner at accept
// time, and the demotion re-checks that an active owner remains (last-owner guard). Every applied step
// writes an audit_log row in the same batch. At most one pending offer exists per Space.

import type { Context, Hono } from "hono";
import { requireInternalHmac } from "@naelao/http";
import type { Env } from "./index.js";
import type { MemberProjector } from "./member-role-change.js";

// D1 table for D02.M2.8. Mirrored as migration infra/migrations/0347_space_ownership_transfers.sql (lead adds it).
export const SPACE_OWNERSHIP_TRANSFER_DDL = `
CREATE TABLE IF NOT EXISTS space_ownership_transfers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  from_end_user_id TEXT NOT NULL,
  to_end_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_space_ownership_one_pending
  ON space_ownership_transfers(tenant_id, space_id) WHERE status='pending';
`;

export const OWNERSHIP_OFFER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type OwnershipTransferDecision =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 404 | 409; error_code: string };

/** Rules for making an offer. `targetRole` is the offeree's stored role; `targetSuspended` is true when suspended. */
export function decideOwnershipOffer(input: {
  actorId: string;
  actorRole: string | null;
  targetId: string;
  targetRole: string | null;
  targetSuspended: boolean;
}): OwnershipTransferDecision {
  if (input.actorRole !== "owner") return { ok: false, status: 403, error_code: "owner_required" };
  if (input.targetId === input.actorId) return { ok: false, status: 400, error_code: "cannot_transfer_to_self" };
  if (!input.targetRole || input.targetSuspended) return { ok: false, status: 404, error_code: "member_not_found" };
  if (input.targetRole === "owner") return { ok: false, status: 409, error_code: "target_already_owner" };
  return { ok: true };
}

/** Pure check that an offer may still be accepted. */
export function decideOwnershipAccept(input: {
  actorId: string;
  transfer: { status: string; to_end_user_id: string; expires_at: string } | null;
  nowIso: string;
}): OwnershipTransferDecision {
  const { actorId, transfer, nowIso } = input;
  if (!transfer) return { ok: false, status: 404, error_code: "transfer_not_found" };
  if (transfer.to_end_user_id !== actorId) return { ok: false, status: 403, error_code: "not_the_offeree" };
  if (transfer.status !== "pending") return { ok: false, status: 409, error_code: "transfer_not_pending" };
  if (transfer.expires_at <= nowIso) return { ok: false, status: 409, error_code: "transfer_expired" };
  return { ok: true };
}

function headerContext(c: Context<{ Bindings: Env }>) {
  return {
    tenantId: c.req.header("x-naelao-tenant-id") ?? "",
    actorId: c.req.header("x-naelao-user-id") ?? "",
    isProductUser: c.req.header("x-naelao-role") === "product_end_user",
  };
}

async function storedRole(db: D1Database, spaceId: string, tenantId: string, userId: string) {
  return db.prepare(`SELECT role, suspended_at FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=?`)
    .bind(spaceId, tenantId, userId).first<{ role: string; suspended_at: string | null }>();
}

function normalizeRole(role: string | null | undefined): string | null {
  if (!role) return null;
  return role === "moderator" ? "admin" : role;
}

export function registerOwnershipTransferRoutes(app: Hono<{ Bindings: Env }>, project?: MemberProjector) {
  const base = "/spaces/:spaceId/ownership-transfers";
  const hmac = requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET);
  app.use(base, hmac);
  app.use(`${base}/*`, hmac);

  app.post(base, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const { tenantId, actorId, isProductUser } = headerContext(c);
    if (!isProductUser || !tenantId || !actorId) return c.json({ error_code: "forbidden" }, 403);
    const body = await c.req.json<{ to_end_user_id?: unknown }>().catch(() => null);
    const targetId = typeof body?.to_end_user_id === "string" ? body.to_end_user_id.trim() : "";
    if (!targetId) return c.json({ error_code: "invalid_target", message: "to_end_user_id is required" }, 400);

    const db = c.env.PLATFORM_DB;
    const actor = await storedRole(db, spaceId, tenantId, actorId);
    const target = await storedRole(db, spaceId, tenantId, targetId);
    const decision = decideOwnershipOffer({
      actorId, actorRole: actor && !actor.suspended_at ? normalizeRole(actor.role) : null,
      targetId, targetRole: target ? normalizeRole(target.role) : null, targetSuspended: target?.suspended_at != null,
    });
    if (!decision.ok) return c.json({ error_code: decision.error_code }, decision.status);

    const now = new Date();
    const id = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + OWNERSHIP_OFFER_TTL_MS).toISOString();
    try {
      await db.batch([
        db.prepare(
          `INSERT INTO space_ownership_transfers (id,tenant_id,space_id,from_end_user_id,to_end_user_id,status,created_at,expires_at)
           VALUES (?,?,?,?,?,'pending',?,?)`
        ).bind(id, tenantId, spaceId, actorId, targetId, now.toISOString(), expiresAt),
        db.prepare(
          `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
           VALUES (?,?,?,'product_end_user','space_ownership_offered','space',?,?,?)`
        ).bind(crypto.randomUUID(), tenantId, actorId, spaceId,
          JSON.stringify({ space_id: spaceId, transfer_id: id, to_end_user_id: targetId }), now.toISOString()),
      ]);
    } catch {
      // The partial unique index allows one pending offer per Space.
      return c.json({ error_code: "transfer_already_pending" }, 409);
    }
    return c.json({ id, space_id: spaceId, from_end_user_id: actorId, to_end_user_id: targetId, status: "pending", expires_at: expiresAt }, 201);
  });

  app.get(base, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const { tenantId, actorId, isProductUser } = headerContext(c);
    if (!isProductUser || !tenantId || !actorId) return c.json({ error_code: "forbidden" }, 403);
    const db = c.env.PLATFORM_DB;
    const actor = await storedRole(db, spaceId, tenantId, actorId);
    const role = actor && !actor.suspended_at ? normalizeRole(actor.role) : null;
    if (role !== "owner" && role !== "admin") return c.json({ error_code: "owner_or_admin_required" }, 403);
    const rows = await db.prepare(
      `SELECT id, from_end_user_id, to_end_user_id, status, created_at, expires_at FROM space_ownership_transfers
        WHERE space_id=? AND tenant_id=? AND status='pending' AND expires_at > ? ORDER BY created_at`
    ).bind(spaceId, tenantId, new Date().toISOString()).all<Record<string, unknown>>();
    return c.json({ data: rows.results ?? [] });
  });

  app.post(`${base}/:transferId/accept`, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const transferId = c.req.param("transferId") ?? "";
    const { tenantId, actorId, isProductUser } = headerContext(c);
    if (!isProductUser || !tenantId || !actorId) return c.json({ error_code: "forbidden" }, 403);
    const db = c.env.PLATFORM_DB;
    const transfer = await db.prepare(
      `SELECT id, from_end_user_id, to_end_user_id, status, expires_at FROM space_ownership_transfers WHERE id=? AND space_id=? AND tenant_id=?`
    ).bind(transferId, spaceId, tenantId).first<{ id: string; from_end_user_id: string; to_end_user_id: string; status: string; expires_at: string }>();
    const nowIso = new Date().toISOString();
    const decision = decideOwnershipAccept({ actorId, transfer, nowIso });
    if (!decision.ok) return c.json({ error_code: decision.error_code }, decision.status);
    const offerer = await storedRole(db, spaceId, tenantId, transfer!.from_end_user_id);
    const offeree = await storedRole(db, spaceId, tenantId, actorId);
    if (!offerer || offerer.suspended_at || normalizeRole(offerer.role) !== "owner")
      return c.json({ error_code: "offerer_not_owner" }, 409);
    if (!offeree || offeree.suspended_at) return c.json({ error_code: "member_not_found" }, 404);

    // Every statement is conditioned on this accept (resolved_by = actor), so a concurrent change
    // cannot apply half of the transfer.
    const accepted = `EXISTS (SELECT 1 FROM space_ownership_transfers t WHERE t.id=? AND t.status='accepted' AND t.resolved_by=?)`;
    await db.batch([
      db.prepare(
        `UPDATE space_ownership_transfers SET status='accepted', resolved_by=?, resolved_at=?
          WHERE id=? AND space_id=? AND tenant_id=? AND status='pending' AND expires_at > ?
            AND to_end_user_id=?
            AND EXISTS (SELECT 1 FROM space_members o WHERE o.space_id=? AND o.tenant_id=? AND o.end_user_id=? AND o.role='owner' AND o.suspended_at IS NULL)
            AND EXISTS (SELECT 1 FROM space_members m WHERE m.space_id=? AND m.tenant_id=? AND m.end_user_id=? AND m.suspended_at IS NULL)`
      ).bind(actorId, nowIso, transferId, spaceId, tenantId, nowIso, actorId,
        spaceId, tenantId, transfer!.from_end_user_id, spaceId, tenantId, actorId),
      db.prepare(
        `UPDATE space_members SET role='owner' WHERE space_id=? AND tenant_id=? AND end_user_id=? AND suspended_at IS NULL AND ${accepted}`
      ).bind(spaceId, tenantId, actorId, transferId, actorId),
      // Last-owner guard: the offering owner steps down only while the new owner is an active owner.
      db.prepare(
        `UPDATE space_members SET role='admin' WHERE space_id=? AND tenant_id=? AND end_user_id=? AND role='owner'
          AND (SELECT COUNT(*) FROM space_members o WHERE o.space_id=? AND o.tenant_id=? AND o.role='owner' AND o.suspended_at IS NULL) > 1
          AND ${accepted}`
      ).bind(spaceId, tenantId, transfer!.from_end_user_id, spaceId, tenantId, transferId, actorId),
      db.prepare(
        `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
         SELECT ?,?,?,'product_end_user','space_ownership_transferred','space',?,?,? WHERE ${accepted}`
      ).bind(crypto.randomUUID(), tenantId, actorId, spaceId,
        JSON.stringify({ space_id: spaceId, transfer_id: transferId, from_end_user_id: transfer!.from_end_user_id, to_end_user_id: actorId }),
        nowIso, transferId, actorId),
    ]);
    const check = await db.prepare(
      `SELECT status FROM space_ownership_transfers WHERE id=? AND status='accepted' AND resolved_by=?`
    ).bind(transferId, actorId).first<{ status: string }>();
    if (!check) return c.json({ error_code: "transfer_conflict" }, 409);
    if (project) {
      await project(c, spaceId, tenantId, actorId, "owner");
      await project(c, spaceId, tenantId, transfer!.from_end_user_id, "admin");
    }
    return c.json({ id: transferId, status: "accepted", new_owner_end_user_id: actorId, previous_owner_end_user_id: transfer!.from_end_user_id });
  });

  app.post(`${base}/:transferId/cancel`, async (c) => {
    const spaceId = c.req.param("spaceId") ?? "";
    const transferId = c.req.param("transferId") ?? "";
    const { tenantId, actorId, isProductUser } = headerContext(c);
    if (!isProductUser || !tenantId || !actorId) return c.json({ error_code: "forbidden" }, 403);
    const db = c.env.PLATFORM_DB;
    const nowIso = new Date().toISOString();
    const result = await db.prepare(
      `UPDATE space_ownership_transfers SET status='cancelled', resolved_by=?, resolved_at=?
        WHERE id=? AND space_id=? AND tenant_id=? AND status='pending' AND from_end_user_id=?`
    ).bind(actorId, nowIso, transferId, spaceId, tenantId, actorId).run();
    if ((result.meta?.changes ?? 0) !== 1) return c.json({ error_code: "transfer_not_cancellable" }, 409);
    await db.prepare(
      `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
       VALUES (?,?,?,'product_end_user','space_ownership_cancelled','space',?,?,?)`
    ).bind(crypto.randomUUID(), tenantId, actorId, spaceId, JSON.stringify({ space_id: spaceId, transfer_id: transferId }), nowIso).run();
    return c.json({ id: transferId, status: "cancelled" });
  });
}

