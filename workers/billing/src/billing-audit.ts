// 11.G12: checkout, subscription and payment events in the audit log. An organisation's events carry
// resource `org`; a product user's carry `product_user`, which the Space audit view shows where they are the owner.
// Template and marketplace money events carry resource `org` (a paid license belongs to the buying organisation)
// or `space` (a template subscription belongs to one Space).
// Metadata only (plan name): no amounts, emails or provider ids in the event data. A failed write never fails the payment path.
import type { NormalizedBillingEvent } from "@naelao/billing-core";

interface Entry {
  id: string; eventType: string; actorId: string | null; plan?: string;
  resourceType: "org" | "product_user" | "space"; resourceId: string;
  /** Known for an organisation; for a product user it is read from their Product, and for a Space from the Space. */
  tenantId?: string; productId?: string;
}

async function write(db: D1Database, entry: Entry): Promise<void> {
  try {
    const columns = "INSERT OR IGNORE INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)";
    const tail = [entry.actorId, entry.actorId ? "user" : "system", entry.eventType, entry.resourceType, entry.resourceId,
      JSON.stringify({ plan: entry.plan }), new Date().toISOString()];
    await (entry.tenantId
      ? db.prepare(`${columns} VALUES (?,?,?,?,?,?,?,?,?)`).bind(entry.id, entry.tenantId, ...tail)
      : db.prepare(`${columns} SELECT ?, tenant_id, ?,?,?,?,?,?,? FROM ${entry.resourceType === "space" ? "spaces" : "products"} WHERE id = ?`)
        .bind(entry.id, ...tail, entry.resourceType === "space" ? entry.resourceId : entry.productId)
    ).run();
  } catch {
    console.warn("billing_audit_failed", entry.eventType);
  }
}

export function recordCheckoutStarted(db: D1Database, input: { tenantId: string; actorId: string | null; resourceType: "org" | "product_user"; resourceId: string; plan: string }) {
  return write(db, { ...input, id: crypto.randomUUID(), eventType: "billing_checkout_started" });
}

/** A provider webhook for an organisation's or a product user's plan. Redelivery writes nothing new. */
export async function recordBillingEvent(db: D1Database, event: NormalizedBillingEvent): Promise<void> {
  const meta = (event.metadata ?? {}) as Record<string, unknown>;
  const user = meta.kind === "product_user_plan";
  const resourceId = user ? meta.end_user_id : meta.org_id;
  if (typeof resourceId !== "string" || !resourceId || typeof meta.plan !== "string") return;
  const id = `billing:${[event.provider, event.providerEventId ?? "", event.subscriptionId ?? "", event.type, event.providerUpdatedAt ?? "", resourceId].join(":")}`;
  await write(db, { id, eventType: `billing_${event.type.replace(/\./g, "_")}`, actorId: null, plan: meta.plan, resourceId,
    resourceType: user ? "product_user" : "org",
    ...(user ? { productId: String(meta.product_id ?? "") } : { tenantId: resourceId }) });
}

/** A captured template or marketplace payment or refund. `ref` names the provider event, so redelivery writes nothing new. */
export function recordTemplateMoneyEvent(db: D1Database, input: {
  eventType: "billing_template_purchased" | "billing_template_charged_twice" | "billing_template_refunded"
    | "billing_template_payment" | "billing_template_payment_refunded";
  ref: string; resourceType: "org" | "space"; resourceId: string;
}) {
  const { ref, ...entry } = input;
  return write(db, { ...entry, id: `billing:${entry.eventType}:${ref}`, actorId: null,
    ...(entry.resourceType === "org" ? { tenantId: entry.resourceId } : {}) });
}
