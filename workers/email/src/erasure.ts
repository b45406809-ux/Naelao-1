// Organization erasure for Naelao Email (D-064). One call processes one bounded page so the
// erasure workflow can retry each step: R2 objects go first, then the row that pointed to them,
// and only when no object remains are the tenant's rows deleted, children before parents.
import type { Env } from "./index.js";

const PAGE = 500;
const R2_BATCH = 100;

/** Child-first order follows the foreign keys declared in migrations 0294-0306. */
export const NEMAIL_ERASURE_TABLES = [
  "nemail_webhook_attempts", "nemail_webhook_deliveries", "nemail_events", "nemail_usage", "nemail_deliveries",
  "nemail_attachments", "nemail_drafts", "nemail_messages", "nemail_threads", "nemail_addresses", "nemail_webhooks",
  "nemail_inboxes", "nemail_domains", "nemail_suppressions", "nemail_idempotency", "nemail_api_keys",
] as const;

export interface NemailErasureResult { tenants: number; objectsDeleted: number; complete: boolean }

async function deleteObjects(env: Env, keys: string[]): Promise<void> {
  if (!keys.length) return;
  if (!env.NEMAIL_R2) throw new Error("nemail_r2_unavailable");
  for (let index = 0; index < keys.length; index += R2_BATCH) await env.NEMAIL_R2.delete(keys.slice(index, index + R2_BATCH));
}

export async function eraseNemailForOrg(env: Env, orgId: string): Promise<NemailErasureResult> {
  const db = env.PLATFORM_DB;
  const { results: tenants } = await db.prepare("SELECT id FROM nemail_tenants WHERE org_id=? ORDER BY id").bind(orgId).all<{ id: string }>();
  let objectsDeleted = 0;
  for (const { id: tenantId } of tenants) {
    // Attachments: delete the object, then the row (nothing references attachments).
    const { results: attachments } = await db.prepare(
      "SELECT id,r2_key FROM nemail_attachments WHERE nemail_tenant_id=? ORDER BY id LIMIT ?",
    ).bind(tenantId, PAGE).all<{ id: string; r2_key: string | null }>();
    if (attachments.length) {
      const keys = attachments.flatMap(row => row.r2_key ? [row.r2_key] : []);
      await deleteObjects(env, keys);
      objectsDeleted += keys.length;
      await db.batch(attachments.map(row => db.prepare("DELETE FROM nemail_attachments WHERE id=? AND nemail_tenant_id=?").bind(row.id, tenantId)));
      return { tenants: tenants.length, objectsDeleted, complete: false };
    }
    // Raw messages: delete the object, then clear the pointer; the message row goes in the final pass.
    const { results: raws } = await db.prepare(
      "SELECT id,raw_r2_key FROM nemail_messages WHERE nemail_tenant_id=? AND raw_r2_key IS NOT NULL ORDER BY id LIMIT ?",
    ).bind(tenantId, PAGE).all<{ id: string; raw_r2_key: string }>();
    if (raws.length) {
      await deleteObjects(env, raws.map(row => row.raw_r2_key));
      objectsDeleted += raws.length;
      await db.batch(raws.map(row => db.prepare("UPDATE nemail_messages SET raw_r2_key=NULL WHERE id=? AND nemail_tenant_id=?").bind(row.id, tenantId)));
      return { tenants: tenants.length, objectsDeleted, complete: false };
    }
    await db.batch([
      ...NEMAIL_ERASURE_TABLES.map(table => db.prepare(`DELETE FROM ${table} WHERE nemail_tenant_id=?`).bind(tenantId)),
      db.prepare("DELETE FROM nemail_tenants WHERE id=? AND org_id=?").bind(tenantId, orgId),
    ]);
  }
  return { tenants: tenants.length, objectsDeleted, complete: true };
}
