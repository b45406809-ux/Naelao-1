// D01.W10: staging-only builder personas for live tests. Synthetic example.com addresses only.
//
// Guard: the runtime ENVIRONMENT must be exactly "staging", a STAGING_SEED_TOKEN of at least 32
// characters must be configured, and the request must present it. Anything else answers 404 and
// writes nothing, so production refuses even when someone holds the token.
//
// Passwords and the 2FA secret are derived from the seed token and run id, so a repeated seed call
// matches rows already stored and the response stays consistent.

import { deriveStagingSecret as derive, hashPassword, hexPassword, personaEmail, STAGING_PERSONAS } from "@naelao/auth";

export { isValidRunId, personaEmail, STAGING_PERSONAS, STAGING_SEED_HEADER, stagingSeedAllowed, type StagingPersona, type StagingSeedEnv } from "@naelao/auth";
import { base32Encode } from "./totp.js";
import { sealTotpSecret } from "./totp-box.js";

function ids(personaId: string, runId: string) {
  return {
    userId: `staging-user-${personaId}-${runId}`,
    orgId: `staging-org-${personaId}-${runId}`,
    subscriptionId: `staging-sub-${personaId}-${runId}`,
  };
}

export interface SeededPersona {
  id: string;
  email: string;
  password: string;
  user_id: string;
  totp_secret?: string;
}

interface SeedDb {
  prepare(query: string): { bind(...values: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> } };
  batch(statements: unknown[]): Promise<unknown>;
}

export async function seedStagingBuilderPersonas(
  db: unknown,
  runId: string,
  seedToken: string,
  platformSecret: string
): Promise<SeededPersona[]> {
  const d = db as SeedDb;
  const out: SeededPersona[] = [];
  for (const persona of STAGING_PERSONAS.filter((p) => p.kind === "builder")) {
    const { userId, orgId, subscriptionId } = ids(persona.id, runId);
    const email = personaEmail(persona.id, runId);
    const password = hexPassword(await derive(seedToken, `password:${persona.id}:${runId}`, 16));
    const passwordHash = JSON.stringify(await hashPassword(password));
    const status = persona.id === "builder-lapsed" ? "past_due" : "active";
    let totpSecret: string | undefined;
    let totpSealed: string | null = null;
    if (persona.id === "2fa-user") {
      totpSecret = base32Encode(await derive(seedToken, `totp:${persona.id}:${runId}`, 20));
      totpSealed = await sealTotpSecret(totpSecret, userId, platformSecret);
    }
    await d.batch([
      d.prepare("INSERT OR IGNORE INTO orgs (id, name, owner_id) VALUES (?1, ?2, ?3)").bind(orgId, `Staging persona ${persona.id}`, userId),
      d.prepare("INSERT OR IGNORE INTO users (id, email, password_hash, org_id, status) VALUES (?1, ?2, ?3, ?4, 'active')").bind(userId, email, passwordHash, orgId),
      d.prepare("INSERT OR IGNORE INTO org_members (org_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', datetime('now'))").bind(orgId, userId),
      d.prepare("INSERT OR IGNORE INTO subscriptions (id, org_id, plan_tier, status) VALUES (?1, ?2, ?3, ?4)").bind(subscriptionId, orgId, "free", status),
      d.prepare("UPDATE users SET totp_secret_enc = ?1, totp_enabled = ?2 WHERE id = ?3 AND ?1 IS NOT NULL").bind(totpSealed, totpSealed ? 1 : 0, userId),
    ]);
    out.push({ id: persona.id, email, password, user_id: userId, ...(totpSecret ? { totp_secret: totpSecret } : {}) });
  }
  return out;
}

export async function cleanupStagingBuilderPersonas(db: unknown, runId: string): Promise<number> {
  const d = db as SeedDb;
  let removed = 0;
  for (const persona of STAGING_PERSONAS.filter((p) => p.kind === "builder")) {
    const { userId, orgId } = ids(persona.id, runId);
    await d.batch([
      d.prepare("DELETE FROM user_backup_codes WHERE user_id = ?1").bind(userId),
      d.prepare("DELETE FROM org_members WHERE user_id = ?1").bind(userId),
      d.prepare("DELETE FROM subscriptions WHERE org_id = ?1").bind(orgId),
      d.prepare("DELETE FROM users WHERE id = ?1").bind(userId),
      d.prepare("DELETE FROM orgs WHERE id = ?1").bind(orgId),
    ]);
    removed++;
  }
  return removed;
}
