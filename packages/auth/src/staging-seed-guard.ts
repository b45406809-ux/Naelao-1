// D01.W10: the guard, persona list and derivations shared by the workers that seed staging test users.
// Seeding is refused unless ENVIRONMENT is exactly "staging" and the caller presents STAGING_SEED_TOKEN.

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

export async function deriveStagingSecret(token: string, label: string, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(label)));
  return mac.slice(0, bytes);
}

export function hexPassword(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}
