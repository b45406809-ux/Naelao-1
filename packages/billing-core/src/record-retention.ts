// Part 30 P30.10 (confirmed by the owner): how long run records and the audit log are kept, by plan.
import { normalizeCatalogPlan, type CatalogPlan } from "./openrouter-plan-catalog.js";

export const RUN_RECORD_DAYS: Record<CatalogPlan, number> = { free: 30, growth: 90, business: 365, enterprise: 365 };
export const AUDIT_LOG_DAYS: Record<CatalogPlan, number> = { free: 90, growth: 365, business: 1095, enterprise: 1095 };

/** The plan a Space is on: its owner's own subscription, or else the organisation's. */
export async function spaceRetentionPlan(db: D1Database, tenantId: string, spaceId: string): Promise<CatalogPlan> {
  const own = await db.prepare(
    `SELECT sub.plan_tier FROM spaces s
      JOIN space_members m ON m.space_id = s.id AND m.role = 'owner'
      JOIN product_user_subscriptions sub ON sub.product_id = s.product_id AND sub.end_user_id = m.end_user_id
     WHERE s.id = ? AND s.tenant_id = ? AND sub.status IN ('active','trialing','past_due') LIMIT 1`,
  ).bind(spaceId, tenantId).first<{ plan_tier: string }>();
  if (own) return normalizeCatalogPlan(own.plan_tier);
  const org = await db.prepare("SELECT plan_tier FROM orgs WHERE id = ?").bind(tenantId).first<{ plan_tier: string }>();
  return normalizeCatalogPlan(org?.plan_tier);
}
