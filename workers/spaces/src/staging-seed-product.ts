// D01.W10: the product-side staging personas. A product persona is a signed-up person in one product;
// the space-* personas also hold that role in one business Space of the same product. "anon" has no row.
import { deriveStagingSecret, hashPassword, hexPassword, personaEmail, STAGING_PERSONAS } from "@naelao/auth";

const SPACE_ROLES: Record<string, string> = { "space-owner": "owner", "space-admin": "admin", "space-member": "member", "space-viewer": "viewer" };

/** The seeded builder-owner's org, which owns the staging business Space. */
export const stagingTenantId = (runId: string): string => `staging-org-builder-owner-${runId}`;
export const stagingSpaceId = (runId: string): string => `staging-space-${runId}`;
export const stagingEndUserId = (personaId: string, runId: string): string => `staging-enduser-${personaId}-${runId}`;

export interface SeededProductPersona {
  id: string;
  email: string | null;
  password: string | null;
  end_user_id: string | null;
  space_id: string | null;
  role: string | null;
}

const productPersonas = () => STAGING_PERSONAS.filter((p) => p.kind === "product");

export async function seedStagingProductPersonas(db: D1Database, runId: string, productId: string, tenantId: string, seedToken: string): Promise<SeededProductPersona[]> {
  const spaceId = stagingSpaceId(runId);
  await db.prepare("INSERT OR IGNORE INTO spaces (id, tenant_id, spacetype_id, name, product_id) VALUES (?, ?, 'staging-persona', ?, ?)")
    .bind(spaceId, tenantId, `Staging persona space ${runId}`, productId).run();
  const out: SeededProductPersona[] = [];
  for (const { id } of productPersonas()) {
    if (id === "anon") { out.push({ id, email: null, password: null, end_user_id: null, space_id: null, role: null }); continue; }
    const endUserId = stagingEndUserId(id, runId);
    const email = personaEmail(id, runId);
    const password = hexPassword(await deriveStagingSecret(seedToken, `password:${id}:${runId}`, 16));
    await db.prepare(
      `INSERT OR IGNORE INTO product_end_users (product_space_id, end_user_id, email, display_name, password_hash, email_verified_at, suspended_at, deleted_at, first_seen_at)
       VALUES (?, ?, ?, ?, ?, CASE WHEN ? THEN datetime('now') END, CASE WHEN ? THEN datetime('now') END, CASE WHEN ? THEN datetime('now') END, datetime('now'))`,
    ).bind(productId, endUserId, email, `Staging ${id}`, JSON.stringify(await hashPassword(password)),
      id === "unverified" ? 0 : 1, id === "suspended" ? 1 : 0, id === "erased" ? 1 : 0).run();
    const role = SPACE_ROLES[id] ?? null;
    if (role) await db.prepare("INSERT OR IGNORE INTO space_members (id, space_id, tenant_id, end_user_id, role) VALUES (?, ?, ?, ?, ?)")
      .bind(`staging-member-${id}-${runId}`, spaceId, tenantId, endUserId, role).run();
    out.push({ id, email, password, end_user_id: endUserId, space_id: role ? spaceId : null, role });
  }
  return out;
}

export async function cleanupStagingProductPersonas(db: D1Database, runId: string): Promise<number> {
  const spaceId = stagingSpaceId(runId);
  await db.prepare("DELETE FROM space_members WHERE space_id = ? AND tenant_id = ?").bind(spaceId, stagingTenantId(runId)).run();
  await db.prepare("DELETE FROM spaces WHERE id = ? AND tenant_id = ? AND spacetype_id = 'staging-persona'").bind(spaceId, stagingTenantId(runId)).run();
  let removed = 0;
  for (const { id } of productPersonas()) {
    if (id === "anon") continue;
    await db.prepare("DELETE FROM product_end_users WHERE end_user_id = ?").bind(stagingEndUserId(id, runId)).run();
    removed++;
  }
  return removed;
}
