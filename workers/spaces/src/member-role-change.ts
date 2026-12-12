// Product-member role changes for a Space: PATCH /spaces/:spaceId/memberships/:endUserId.
//
// Rules (checked here, then re-checked atomically in the UPDATE so a concurrent change cannot
// slip past them):
//  - the caller is an authenticated Product user who is a current owner or admin of the Space;
//  - only an owner may grant the owner role or change an owner's role;
//  - nobody may raise their own role;
//  - a Space always keeps at least one active owner.
// Every applied change writes an audit_log row in the same D1 batch.

import type { Context, Hono } from "hono";
import { requireInternalHmac } from "@naelao/http";
import type { Env } from "./index.js";
import { resolveEndUserSpaceRole, type SpaceRole } from "./space-auth.js";

export type AssignableSpaceRole = "member" | "admin" | "owner";

const ROLE_RANK: Record<SpaceRole, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export function parseAssignableRole(value: unknown): AssignableSpaceRole | null {
  return value === "member" || value === "admin" || value === "owner" ? value : null;
}

function normalizeStoredRole(value: string | null | undefined): SpaceRole | null {
  const role = value === "moderator" ? "admin" : value;
  return role === "viewer" || role === "member" || role === "admin" || role === "owner" ? role : null;
}

export type MemberRoleDecision =
  | { ok: true; changed: boolean }
  | { ok: false; status: 403 | 404 | 409; error_code: string };

/** Pure rule check for one requested role change. `activeOwnerCount` counts unsuspended owners. */
export function decideMemberRoleChange(input: {
  actorId: string;
  actorRole: SpaceRole | null;
  targetId: string;
  targetRole: SpaceRole | null;
  newRole: AssignableSpaceRole;
  activeOwnerCount: number;
}): MemberRoleDecision {
  const { actorId, actorRole, targetId, targetRole, newRole, activeOwnerCount } = input;
  if (actorRole !== "owner" && actorRole !== "admin") return { ok: false, status: 403, error_code: "owner_or_admin_required" };
  if (!targetRole) return { ok: false, status: 404, error_code: "member_not_found" };
  if (targetRole === newRole) return { ok: true, changed: false };
  if ((newRole === "owner" || targetRole === "owner") && actorRole !== "owner")
    return { ok: false, status: 403, error_code: "owner_required_for_owner_change" };
  if (actorId === targetId && ROLE_RANK[newRole] > ROLE_RANK[targetRole])
    return { ok: false, status: 403, error_code: "self_promotion_forbidden" };
  if (targetRole === "owner" && activeOwnerCount <= 1)
    return { ok: false, status: 409, error_code: "last_owner_required" };
  return { ok: true, changed: true };
}

const MEMBERSHIP_PATH = "/spaces/:spaceId/memberships/:endUserId";

/** Projects a D1 membership change into the Space DO. `role: null` means the member left the DO list. */
export type MemberProjector = (c: Context<{ Bindings: Env }>, spaceId: string, tenantId: string, userId: string, role: string | null) => Promise<boolean>;

export function registerMemberRoleRoutes(app: Hono<{ Bindings: Env }>, project?: MemberProjector) {
  app.use(MEMBERSHIP_PATH, requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET));
  app.patch(MEMBERSHIP_PATH, async (c) => {
    const spaceId = c.req.param("spaceId");
    const targetId = c.req.param("endUserId");
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const actorId = c.req.header("x-naelao-user-id") ?? "";
    // Role changes are a Product-member action; builder callers have no Space role to check.
    if (c.req.header("x-naelao-role") !== "product_end_user" || !tenantId || !actorId)
      return c.json({ error_code: "forbidden" }, 403);
    const body = await c.req.json<{ role?: unknown }>().catch(() => null);
    const newRole = parseAssignableRole(body?.role);
    if (!newRole) return c.json({ error_code: "invalid_role", message: "role must be member, admin or owner" }, 400);

    const db = c.env.PLATFORM_DB;
    const actorRole = await resolveEndUserSpaceRole(db, spaceId, actorId, tenantId);
    if (actorRole !== "owner" && actorRole !== "admin") return c.json({ error_code: "owner_or_admin_required" }, 403);
    const target = await db.prepare(
      `SELECT role FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=?`
    ).bind(spaceId, tenantId, targetId).first<{ role: string }>();
    const owners = await db.prepare(
      `SELECT COUNT(*) AS count FROM space_members WHERE space_id=? AND tenant_id=? AND role='owner' AND suspended_at IS NULL`
    ).bind(spaceId, tenantId).first<{ count: number }>();
    const targetRole = target ? normalizeStoredRole(target.role) : null;
    const decision = decideMemberRoleChange({
      actorId, actorRole, targetId, targetRole, newRole, activeOwnerCount: Number(owners?.count ?? 0),
    });
    if (!decision.ok) return c.json({ error_code: decision.error_code }, decision.status);
    if (!decision.changed) return c.json({ end_user_id: targetId, role: newRole, changed: false });

    const now = new Date().toISOString();
    const [update] = await db.batch([
      // Re-check every rule against current rows so a concurrent change cannot bypass them.
      db.prepare(
        `UPDATE space_members SET role=?
          WHERE space_id=? AND tenant_id=? AND end_user_id=? AND role=?
            AND EXISTS (SELECT 1 FROM space_members a WHERE a.space_id=? AND a.tenant_id=? AND a.end_user_id=?
              AND a.suspended_at IS NULL AND a.role IN ('owner','admin','moderator')
              AND ((?='owner' OR space_members.role='owner') = 0 OR a.role='owner'))
            AND (space_members.role!='owner' OR (SELECT COUNT(*) FROM space_members o WHERE o.space_id=? AND o.tenant_id=?
              AND o.role='owner' AND o.suspended_at IS NULL) > 1)`
      ).bind(newRole, spaceId, tenantId, targetId, target!.role, spaceId, tenantId, actorId, newRole, spaceId, tenantId),
      db.prepare(
        `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
         SELECT ?,?,?,'product_end_user','space_member_role_changed','space_member',?,?,? WHERE changes()=1`
      ).bind(crypto.randomUUID(), tenantId, actorId, `${spaceId}:${targetId}`,
        JSON.stringify({ space_id: spaceId, end_user_id: targetId, from: targetRole, to: newRole }), now),
    ]);
    if ((update?.meta.changes ?? 0) !== 1) return c.json({ error_code: "member_role_conflict" }, 409);
    if (!project) return c.json({ end_user_id: targetId, role: newRole, changed: true });
    const projected = await project(c, spaceId, tenantId, targetId, newRole);
    return c.json({ end_user_id: targetId, role: newRole, changed: true, projection: projected ? "applied" : "pending" });
  });
}

// D02.W1 member removal and suspension share the role-change rules: only owners and admins may act,
// only an owner may act on an owner, and a Space always keeps one active owner. Self-removal is not
// here; it belongs to the leave route (D02.W2), so an actor targeting themselves is refused.
export type MemberRemovalDecision =
  | { ok: true }
  | { ok: false; status: 403 | 404 | 409; error_code: string };

export function decideMemberRemoval(input: {
  actorId: string;
  actorRole: SpaceRole | null;
  targetId: string;
  targetRole: SpaceRole | null;
  activeOwnerCount: number;
}): MemberRemovalDecision {
  const { actorId, actorRole, targetId, targetRole, activeOwnerCount } = input;
  if (actorRole !== "owner" && actorRole !== "admin") return { ok: false, status: 403, error_code: "owner_or_admin_required" };
  if (!targetRole) return { ok: false, status: 404, error_code: "member_not_found" };
  if (actorId === targetId) return { ok: false, status: 403, error_code: "use_leave_route" };
  if (targetRole === "owner" && actorRole !== "owner") return { ok: false, status: 403, error_code: "owner_required_for_owner_change" };
  if (targetRole === "owner" && activeOwnerCount <= 1) return { ok: false, status: 409, error_code: "last_owner_required" };
  return { ok: true };
}

const MEMBER_PATH = "/spaces/:spaceId/memberships/:endUserId";
const SUSPEND_PATH = "/spaces/:spaceId/memberships/:endUserId/suspend";

type MemberAction = "remove" | "suspend";

async function handleMemberAction(c: Context<{ Bindings: Env }>, action: MemberAction, project?: MemberProjector) {
  const spaceId = c.req.param("spaceId") ?? "";
  const targetId = c.req.param("endUserId") ?? "";
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const actorId = c.req.header("x-naelao-user-id") ?? "";
  if (c.req.header("x-naelao-role") !== "product_end_user" || !tenantId || !actorId)
    return c.json({ error_code: "forbidden" }, 403);

  const db = c.env.PLATFORM_DB;
  const actorRole = await resolveEndUserSpaceRole(db, spaceId, actorId, tenantId);
  const target = await db.prepare(
    `SELECT role, suspended_at FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=?`
  ).bind(spaceId, tenantId, targetId).first<{ role: string; suspended_at: string | null }>();
  const owners = await db.prepare(
    `SELECT COUNT(*) AS count FROM space_members WHERE space_id=? AND tenant_id=? AND role='owner' AND suspended_at IS NULL`
  ).bind(spaceId, tenantId).first<{ count: number }>();
  const targetRole = target ? normalizeStoredRole(target.role) : null;
  const decision = decideMemberRemoval({ actorId, actorRole, targetId, targetRole, activeOwnerCount: Number(owners?.count ?? 0) });
  if (!decision.ok) return c.json({ error_code: decision.error_code }, decision.status);
  if (action === "suspend" && target!.suspended_at !== null) return c.json({ end_user_id: targetId, suspended: true, changed: false });

  const now = new Date().toISOString();
  // Re-check the actor and the last-owner rule against current rows inside the same batch.
  const guard = `AND EXISTS (SELECT 1 FROM space_members a WHERE a.space_id=? AND a.tenant_id=? AND a.end_user_id=?
      AND a.suspended_at IS NULL AND a.role IN ('owner','admin','moderator') AND (space_members.role!='owner' OR a.role='owner'))
    AND (space_members.role!='owner' OR (SELECT COUNT(*) FROM space_members o WHERE o.space_id=? AND o.tenant_id=?
      AND o.role='owner' AND o.suspended_at IS NULL) > 1)`;
  const guardBinds = [spaceId, tenantId, actorId, spaceId, tenantId];
  const mutation = action === "remove"
    ? db.prepare(`DELETE FROM space_members WHERE space_id=? AND tenant_id=? AND end_user_id=? AND role=? ${guard}`)
      .bind(spaceId, tenantId, targetId, target!.role, ...guardBinds)
    : db.prepare(`UPDATE space_members SET suspended_at=? WHERE space_id=? AND tenant_id=? AND end_user_id=? AND role=? AND suspended_at IS NULL ${guard}`)
      .bind(now, spaceId, tenantId, targetId, target!.role, ...guardBinds);
  const eventType = action === "remove" ? "space_member_removed" : "space_member_suspended";
  const [result] = await db.batch([
    mutation,
    db.prepare(
      `INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
       SELECT ?,?,?,'product_end_user',?,'space_member',?,?,? WHERE changes()=1`
    ).bind(crypto.randomUUID(), tenantId, actorId, eventType, `${spaceId}:${targetId}`,
      JSON.stringify({ space_id: spaceId, end_user_id: targetId, role: targetRole }), now),
  ]);
  if ((result?.meta.changes ?? 0) !== 1) return c.json({ error_code: "member_change_conflict" }, 409);
  // Suspension and removal both leave the Space DO member list: the DO has no suspended state.
  const projected = project ? await project(c, spaceId, tenantId, targetId, null) : undefined;
  const projection = projected === undefined ? {} : { projection: projected ? "applied" : "pending" };
  return action === "remove"
    ? c.json({ end_user_id: targetId, removed: true, ...projection })
    : c.json({ end_user_id: targetId, suspended: true, changed: true, ...projection });
}

export function registerMemberRemovalRoutes(app: Hono<{ Bindings: Env }>, project?: MemberProjector) {
  const hmac = requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET);
  app.use(MEMBER_PATH, hmac);
  app.use(SUSPEND_PATH, hmac);
  app.delete(MEMBER_PATH, (c) => handleMemberAction(c, "remove", project));
  app.post(SUSPEND_PATH, (c) => handleMemberAction(c, "suspend", project));
}
