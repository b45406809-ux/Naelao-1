// D01.W10: staging-only builder personas for live tests. Synthetic example.com addresses only.
//
// Guard: the runtime ENVIRONMENT must be exactly "staging", a STAGING_SEED_TOKEN of at least 32
// characters must be configured, and the request must present it. Anything else answers 404 and
// writes nothing, so production refuses even when someone holds the token.
//
// Passwords and the 2FA secret are derived from the seed token and run id, so a repeated seed call
// matches rows already stored and the response stays consistent.

import { hashPassword } from "@naelao/auth";
import { base32Encode } from "./totp.js";
import { sealTotpSecret } from "./totp-box.js";

export const STAGING_SEED_HEADER = "x-naelao-staging-seed-token";
const MIN_TOKEN_LENGTH = 32;
const RUN_ID = /^[a-z0-9][a-z0-9-]{2,31}$/;

export interface StagingSeedEnv {
  ENVIRONMENT?: string;
  STAGING_SEED_TOKEN?: string;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function stagingSeedAllowed(env: StagingSeedEnv, presented: string | undefined): boolean {
  if (env.ENVIRONMENT !== "staging") return false;
  const configured = env.STAGING_SEED_TOKEN;
  if (!configured || configured.length < MIN_TOKEN_LENGTH || presented === undefined) return false;
  return constantTimeEqual(configured, presented);
}

export function isValidRunId(runId: string): boolean {
  return RUN_ID.test(runId);
}

export interface StagingPersona {
  id: string;
  /** "builder" personas are seeded by workers/auth; "product" personas belong to workers/spaces. */
  kind: "builder" | "product";
}

export const STAGING_PERSONAS: readonly StagingPersona[] = [
  { id: "builder-owner", kind: "builder" },
  { id: "builder-lapsed", kind: "builder" }, // subscription past_due, so billing_state is inactive
  { id: "2fa-user", kind: "builder" }, // TOTP already enabled, secret returned for the test client
  { id: "anon", kind: "product" },
  { id: "unverified", kind: "product" },
  { id: "verified", kind: "product" },
  { id: "space-owner", kind: "product" },
  { id: "space-admin", kind: "product" },
  { id: "space-member", kind: "product" },
  { id: "space-viewer", kind: "product" },
  { id: "suspended", kind: "product" },
  { id: "erased", kind: "product" },
];

export function personaEmail(personaId: string, runId: string): string {
  return `qa+${personaId}+${runId}@example.com`;
}

function ids(personaId: string, runId: string) {
  return {
    userId: `staging-user-${personaId}-${runId}`,
    orgId: `staging-org-${personaId}-${runId}`,
    subscriptionId: `staging-sub-${personaId}-${runId}`,
  };
}

async function derive(token: string, label: string, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(label)));
  return mac.slice(0, bytes);
}

function hexPassword(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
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
