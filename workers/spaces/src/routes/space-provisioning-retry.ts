import type { Hono } from "hono";
import type { Env } from "../index.js";
import { verifyInternalToken } from "@naelao/http";
import { deliverProvisioningOutboxEntry } from "../provisioning-outbox.js";
import type { ProvisionMessage } from "../create-space.js";
import { resolveEndUserSpaceRole } from "../space-auth.js";

export function registerSpaceProvisioningRetryRoute(app: Hono<{ Bindings: Env }>) {
  app.post("/spaces/:spaceId/provisioning/retry", async c => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const userId = c.req.header("x-naelao-user-id") ?? "";
    const spaceId = c.req.param("spaceId");
    const identityRole = c.req.header("x-naelao-role") ?? "";
    if (!tenantId || !userId || !spaceId ||
      !await verifyInternalToken(c.req.header("x-naelao-internal-token"), tenantId, c.env.PLATFORM_SECRET)) {
      return c.json({ error_code: "forbidden" }, 403);
    }
    if (!c.env.PROVISION_QUEUE) return c.json({ error_code: "provisioning_unavailable" }, 503);

    const space = await c.env.PLATFORM_DB.prepare(
      "SELECT status,created_by FROM spaces WHERE id=? AND tenant_id=?"
    ).bind(spaceId, tenantId).first<{ status: string; created_by: string | null }>();
    if (!space || space.status === "deleted") return c.json({ error_code: "not_found" }, 404);
    const role = identityRole === "product_end_user"
      ? await resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, userId, tenantId)
      : identityRole;
    if (role !== "owner" && role !== "admin" && space.created_by !== userId) {
      return c.json({ error_code: "forbidden" }, 403);
    }
    if (space.status !== "error") return c.json({ error_code: "space_not_retryable" }, 409);

    const saved = await c.env.PLATFORM_DB.prepare(
      "SELECT tenant_id,payload_json,status FROM space_provisioning_outbox WHERE space_id=?"
    ).bind(spaceId).first<{ tenant_id: string; payload_json: string; status: string }>();
    if (!saved || saved.tenant_id !== tenantId || !["sent", "pending"].includes(saved.status)) {
      return c.json({ error_code: "provisioning_intent_unavailable" }, 409);
    }
    let message: ProvisionMessage;
    try {
      message = JSON.parse(saved.payload_json) as ProvisionMessage;
    } catch {
      return c.json({ error_code: "provisioning_intent_unavailable" }, 409);
    }
    if (message.type !== "space_provision" || message.spaceId !== spaceId || message.tenantId !== tenantId ||
      typeof message.spaceTypeId !== "string" || typeof message.spaceName !== "string") {
      return c.json({ error_code: "provisioning_intent_unavailable" }, 409);
    }

    const results = await c.env.PLATFORM_DB.batch([
      c.env.PLATFORM_DB.prepare(
        `UPDATE space_provisioning_outbox SET status='pending', next_attempt_at=datetime('now'),
         sent_at=NULL,last_error=NULL,updated_at=datetime('now')
         WHERE space_id=? AND tenant_id=? AND status IN ('sent','pending')
           AND EXISTS (SELECT 1 FROM spaces WHERE id=? AND tenant_id=? AND status='error')`
      ).bind(spaceId, tenantId, spaceId, tenantId),
      c.env.PLATFORM_DB.prepare(
        `UPDATE spaces SET status='provisioning',updated_at=datetime('now')
         WHERE id=? AND tenant_id=? AND status='error'
           AND EXISTS (SELECT 1 FROM space_provisioning_outbox WHERE space_id=? AND tenant_id=? AND status='pending')`
      ).bind(spaceId, tenantId, spaceId, tenantId),
    ]);
    if (!results[1]?.meta.changes) return c.json({ error_code: "space_not_retryable" }, 409);

    // The exact original intent is used. If this immediate send fails, the normal bounded
    // outbox dispatcher retains and retries it; the provisioner lease fences duplicate delivery.
    await deliverProvisioningOutboxEntry(c.env.PLATFORM_DB, c.env.PROVISION_QUEUE, spaceId);
    return c.json({ status: "retry_queued" }, 202, { "cache-control": "no-store" });
  });
}
