// D22.M6.1: the language a Space's new members start in. Table: space_default_languages (see the migration).
import { normalizePreferredLanguage } from "@naelao/types";

export async function readSpaceDefaultLanguage(db: D1Database, tenantId: string, spaceId: string): Promise<string | null> {
  const row = await db.prepare("SELECT language FROM space_default_languages WHERE tenant_id = ? AND space_id = ?").bind(tenantId, spaceId).first<{ language: string }>();
  return row?.language ?? null;
}

/** `null` removes the default. The caller has already checked that this is a Space admin. */
export async function writeSpaceDefaultLanguage(db: D1Database, tenantId: string, spaceId: string, value: unknown):
  Promise<{ ok: true; default_language: string | null } | { ok: false; message: string }> {
  if (value === null) {
    await db.prepare("DELETE FROM space_default_languages WHERE tenant_id = ? AND space_id = ?").bind(tenantId, spaceId).run();
    return { ok: true, default_language: null };
  }
  const language = typeof value === "string" ? normalizePreferredLanguage(value) : null;
  if (!language) return { ok: false, message: "default_language must be a valid BCP-47 language tag or null" };
  await db.prepare("INSERT OR REPLACE INTO space_default_languages (space_id, tenant_id, language) VALUES (?, ?, ?)").bind(spaceId, tenantId, language).run();
  return { ok: true, default_language: language };
}
