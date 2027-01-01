// 11.G7 public API keys with scopes. Keys are created by the workspace owner. The plaintext is shown
// once; only SHA-256 of the secret is stored. Keys are scoped, may expire, and can be revoked. Pure
// logic: the caller supplies the lookup (a D1 read by key id), so the module has no database handle.

export const PUBLIC_API_KEY_SCOPES = [
  "spaces:read",
  "bots:read",
  "bots:run",
  "messages:read",
  "messages:send",
  "usage:read",
] as const;
export type PublicApiKeyScope = (typeof PUBLIC_API_KEY_SCOPES)[number];

const KEY_PATTERN = /^nak_(pak_[A-Za-z0-9]{1,32})\.([A-Za-z0-9_-]{8,128})$/;

export interface GeneratedPublicApiKey {
  /** Shown to the owner once. Never stored. */
  plaintext: string;
  keyId: string;
  /** Non-secret display prefix ("nak_pak_xxxx"). */
  keyPrefix: string;
  /** Hex SHA-256 of the secret part. This is what the table stores. */
  keyHash: string;
}

export interface StoredPublicApiKey {
  id: string;
  tenant_id: string;
  key_hash: string;
  scopes_json: string;
  status: "active" | "revoked" | string;
  expires_at: string | null;
}

export type PublicApiKeyAuthResult =
  | { ok: true; keyId: string; tenantId: string; scopes: PublicApiKeyScope[] }
  | { ok: false; reason: "missing" | "malformed" | "unknown" | "revoked" | "expired" | "scope_denied" };

const toHex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
}

export async function generatePublicApiKey(): Promise<GeneratedPublicApiKey> {
  const idBytes = crypto.getRandomValues(new Uint8Array(8));
  const keyId = `pak_${toHex(idBytes)}`;
  const secret = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const plaintext = `nak_${keyId}.${secret}`;
  return { plaintext, keyId, keyPrefix: plaintext.slice(0, 12), keyHash: await sha256Hex(secret) };
}

/** A new secret for an existing key id; the caller replaces the stored hash. */
export async function rotatePublicApiKey(keyId: string): Promise<GeneratedPublicApiKey> {
  const fresh = await generatePublicApiKey();
  const plaintext = `nak_${keyId}.${fresh.plaintext.slice(fresh.plaintext.indexOf(".") + 1)}`;
  return { plaintext, keyId, keyPrefix: plaintext.slice(0, 12), keyHash: fresh.keyHash };
}

export function parsePublicApiKey(value: string | undefined | null): { keyId: string; secret: string } | null {
  if (typeof value !== "string") return null;
  const match = KEY_PATTERN.exec(value);
  if (!match?.[1] || !match[2]) return null;
  return { keyId: match[1], secret: match[2] };
}

/** Validates a scope list from an API body. Null when empty, not an array, or any scope is not catalogued. */
export function normalizeScopes(value: unknown): PublicApiKeyScope[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const known = new Set<string>(PUBLIC_API_KEY_SCOPES);
  if (!value.every(s => typeof s === "string" && known.has(s))) return null;
  return [...new Set(value as PublicApiKeyScope[])];
}

/** Keys are created by the owner only (admins and members cannot mint programmatic access). */
export function canCreatePublicApiKey(role: string): boolean {
  return role === "owner";
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function authorizePublicApiKey(input: {
  header: string | undefined | null;
  requiredScope: PublicApiKeyScope;
  lookup: (keyId: string) => Promise<StoredPublicApiKey | null>;
  now: Date;
}): Promise<PublicApiKeyAuthResult> {
  if (!input.header) return { ok: false, reason: "missing" };
  const token = input.header.startsWith("Bearer ") ? input.header.slice(7) : "";
  const parsed = parsePublicApiKey(token);
  if (!parsed) return { ok: false, reason: "malformed" };
  const stored = await input.lookup(parsed.keyId);
  const presentedHash = await sha256Hex(parsed.secret);
  if (!stored || !constantTimeEqual(presentedHash, stored.key_hash)) return { ok: false, reason: "unknown" };
  if (stored.status !== "active") return { ok: false, reason: "revoked" };
  if (stored.expires_at && Date.parse(stored.expires_at) <= input.now.getTime()) return { ok: false, reason: "expired" };
  const scopes = normalizeScopes(parseScopes(stored.scopes_json)) ?? [];
  if (!scopes.includes(input.requiredScope)) return { ok: false, reason: "scope_denied" };
  return { ok: true, keyId: stored.id, tenantId: stored.tenant_id, scopes };
}

function parseScopes(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}
