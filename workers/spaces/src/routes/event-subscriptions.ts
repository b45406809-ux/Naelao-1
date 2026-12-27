// D20.M2.1: a Space owner or admin subscribes an HTTPS endpoint to the Space's (or one Project's) events.
import { getPlanLimits, isPlanTier } from "@naelao/entitlements";
import { checkSsrf } from "@naelao/security";
import { EVENT_TYPES, isEventType, newSubscriptionSecret, sealSubscriptionSecret } from "@naelao/webhooks";

const ROTATION_OVERLAP_MS = 24 * 3_600_000;

export interface SubscriptionScope { db: D1Database; platformSecret: string; spaceId: string; tenantId: string; userId: string | null }
export interface SubscriptionResult { status: 200 | 201 | 400 | 403 | 404 | 409; body: Record<string, unknown> }

interface Row {
  id: string; url: string; events_json: string; project_id: string | null; enabled: number; failure_count: number;
  last_delivered_at: string | null; disabled_reason: string | null; created_at: string;
}

const failure = (status: SubscriptionResult["status"], error_code: string, message: string): SubscriptionResult =>
  ({ status, body: { error_code, message } });

/** The secret is never read back: it is shown once, by create and by rotate. */
export async function listSubscriptions(scope: SubscriptionScope): Promise<SubscriptionResult> {
  const { results } = await scope.db.prepare(
    `SELECT id, url, events_json, project_id, enabled, failure_count, last_delivered_at, disabled_reason, created_at
       FROM webhook_subscriptions WHERE space_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 100`,
  ).bind(scope.spaceId, scope.tenantId).all<Row>();
  return { status: 200, body: { event_types: EVENT_TYPES, data: results.map(({ events_json, enabled, ...row }) => ({
    ...row, events: JSON.parse(events_json) as string[], enabled: enabled === 1 })) } };
}

export async function createSubscription(scope: SubscriptionScope, input: { url?: unknown; events?: unknown; project_id?: unknown }): Promise<SubscriptionResult> {
  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (!url.startsWith("https://") || url.length > 2_000 || (await checkSsrf(url)).blocked) {
    return failure(400, "invalid_url", "url must be a public https address");
  }
  const events = Array.isArray(input.events) ? [...new Set(input.events)] : [];
  if (events.length === 0 || !events.every(isEventType)) return failure(400, "invalid_events", `events must be from: ${EVENT_TYPES.join(", ")}`);
  const projectId = typeof input.project_id === "string" && input.project_id ? input.project_id : null;
  if (projectId) {
    const project = await scope.db.prepare(
      "SELECT 1 AS present FROM projects p JOIN spaces s ON s.id = p.space_id WHERE p.id = ? AND p.space_id = ? AND s.tenant_id = ?",
    ).bind(projectId, scope.spaceId, scope.tenantId).first();
    if (!project) return failure(404, "project_not_found", "Project not found");
  }
  const org = await scope.db.prepare("SELECT plan_tier FROM orgs WHERE id = ?").bind(scope.tenantId).first<{ plan_tier: string }>();
  const limit = getPlanLimits(isPlanTier(org?.plan_tier) ? org.plan_tier : "free").webhook_subscriptions;
  if (limit === 0) return failure(403, "plan_required", "Webhooks are not part of this plan");
  const secret = newSubscriptionSecret();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  // The count and the insert are one statement, so concurrent creates cannot pass the plan limit.
  const inserted = await scope.db.prepare(
    `INSERT INTO webhook_subscriptions (id, space_id, tenant_id, url, events_json, secret, enabled, failure_count, created_at, updated_at, project_id, created_by_user_id)
     SELECT ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM webhook_subscriptions WHERE tenant_id = ?) < ?`,
  ).bind(id, scope.spaceId, scope.tenantId, url, JSON.stringify(events), await sealSubscriptionSecret(scope.platformSecret, scope.tenantId, secret),
    now, now, projectId, scope.userId, scope.tenantId, limit < 0 ? Number.MAX_SAFE_INTEGER : limit).run();
  if (!inserted.meta.changes) return failure(409, "subscription_limit_reached", `This plan allows ${limit} webhooks`);
  return { status: 201, body: { id, url, events, project_id: projectId, enabled: true, secret } };
}

/** A new secret; deliveries are signed with both for a day so the receiver can switch without loss. */
export async function rotateSubscriptionSecret(scope: SubscriptionScope, id: string): Promise<SubscriptionResult> {
  const secret = newSubscriptionSecret();
  const now = Date.now();
  const updated = await scope.db.prepare(
    `UPDATE webhook_subscriptions SET previous_secret = secret, previous_secret_expires_at = ?, secret = ?, updated_at = ?,
       enabled = 1, failing_since = NULL, failure_count = 0, disabled_reason = NULL
     WHERE id = ? AND space_id = ? AND tenant_id = ?`,
  ).bind(new Date(now + ROTATION_OVERLAP_MS).toISOString(), await sealSubscriptionSecret(scope.platformSecret, scope.tenantId, secret),
    new Date(now).toISOString(), id, scope.spaceId, scope.tenantId).run();
  if (!updated.meta.changes) return failure(404, "not_found", "Webhook not found");
  return { status: 200, body: { id, secret, previous_secret_valid_until: new Date(now + ROTATION_OVERLAP_MS).toISOString() } };
}

export async function deleteSubscription(scope: SubscriptionScope, id: string): Promise<SubscriptionResult> {
  const owned = await scope.db.prepare("SELECT 1 AS present FROM webhook_subscriptions WHERE id = ? AND space_id = ? AND tenant_id = ?")
    .bind(id, scope.spaceId, scope.tenantId).first();
  if (!owned) return failure(404, "not_found", "Webhook not found");
  await scope.db.batch([
    scope.db.prepare("DELETE FROM webhook_deliveries WHERE subscription_id = ?").bind(id),
    scope.db.prepare("DELETE FROM webhook_subscriptions WHERE id = ? AND space_id = ? AND tenant_id = ?").bind(id, scope.spaceId, scope.tenantId),
  ]);
  return { status: 200, body: { id, deleted: true } };
}
