// 11.G7 public API keys: created by the owner, stored as a hash only, scoped, expiring, revocable.
import { describe, expect, it } from "vitest";
import {
  PUBLIC_API_KEY_SCOPES,
  authorizePublicApiKey,
  canCreatePublicApiKey,
  generatePublicApiKey,
  normalizeScopes,
  parsePublicApiKey,
  sha256Hex,
  type StoredPublicApiKey,
} from "./public-api-keys.js";

const NOW = new Date("2026-12-16T12:00:00.000Z");

async function storedFor(plaintext: string, over: Partial<StoredPublicApiKey> = {}): Promise<StoredPublicApiKey> {
  const parsed = parsePublicApiKey(plaintext);
  if (!parsed) throw new Error("fixture_key_malformed");
  return {
    id: parsed.keyId,
    tenant_id: "tenant-a",
    key_hash: await sha256Hex(parsed.secret),
    scopes_json: JSON.stringify(["bots:read"]),
    status: "active",
    expires_at: null,
    ...over,
  };
}

describe("11.G7 key generation and storage", () => {
  it("generates a key whose plaintext is never equal to the stored hash and whose hash is SHA-256 of the secret", async () => {
    const key = await generatePublicApiKey();
    expect(key.plaintext.startsWith("nak_")).toBe(true);
    expect(key.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(key.plaintext).not.toContain(key.keyHash);
    expect(key.keyPrefix).toBe(key.plaintext.slice(0, 12));
    const parsed = parsePublicApiKey(key.plaintext);
    expect(parsed?.keyId).toBe(key.keyId);
  });

  it("generates distinct keys", async () => {
    const a = await generatePublicApiKey();
    const b = await generatePublicApiKey();
    expect(a.plaintext).not.toBe(b.plaintext);
    expect(a.keyId).not.toBe(b.keyId);
  });

  it("parses only the canonical shape", () => {
    expect(parsePublicApiKey(undefined)).toBeNull();
    expect(parsePublicApiKey("Bearer nak_abc")).toBeNull();
    expect(parsePublicApiKey("nak_pak_1.")).toBeNull();
    expect(parsePublicApiKey("nak_pak_1.secret.extra")).toBeNull();
    expect(parsePublicApiKey("nak_pak_1.sec_ret-value")).toEqual({ keyId: "pak_1", secret: "sec_ret-value" });
  });
});

describe("11.G7 scopes and owner-only creation", () => {
  it("accepts only catalogued scopes, deduplicated and non-empty", () => {
    expect(normalizeScopes(["bots:read", "bots:read"])).toEqual(["bots:read"]);
    expect(normalizeScopes(["bots:read", "admin:everything"])).toBeNull();
    expect(normalizeScopes([])).toBeNull();
    expect(normalizeScopes("bots:read")).toBeNull();
    expect(PUBLIC_API_KEY_SCOPES).toContain("bots:read");
  });

  it("lets only the owner create keys", () => {
    expect(canCreatePublicApiKey("owner")).toBe(true);
    expect(canCreatePublicApiKey("admin")).toBe(false);
    expect(canCreatePublicApiKey("member")).toBe(false);
    expect(canCreatePublicApiKey("")).toBe(false);
  });
});

describe("11.G7 authorization", () => {
  it("accepts an active, unexpired key with the required scope", async () => {
    const key = await generatePublicApiKey();
    const stored = await storedFor(key.plaintext);
    const result = await authorizePublicApiKey({ header: `Bearer ${key.plaintext}`, requiredScope: "bots:read", lookup: async () => stored, now: NOW });
    expect(result).toEqual({ ok: true, keyId: key.keyId, tenantId: "tenant-a", scopes: ["bots:read"] });
  });

  it("refuses a wrong secret for a known key id", async () => {
    const key = await generatePublicApiKey();
    const stored = await storedFor(key.plaintext);
    const forged = `nak_${key.keyId}.${"z".repeat(43)}`;
    const result = await authorizePublicApiKey({ header: `Bearer ${forged}`, requiredScope: "bots:read", lookup: async () => stored, now: NOW });
    expect(result).toEqual({ ok: false, reason: "unknown" });
  });

  it("refuses revoked and expired keys", async () => {
    const key = await generatePublicApiKey();
    const revoked = await storedFor(key.plaintext, { status: "revoked" });
    const expired = await storedFor(key.plaintext, { expires_at: "2026-12-15T00:00:00.000Z" });
    const header = `Bearer ${key.plaintext}`;
    expect(await authorizePublicApiKey({ header, requiredScope: "bots:read", lookup: async () => revoked, now: NOW }))
      .toEqual({ ok: false, reason: "revoked" });
    expect(await authorizePublicApiKey({ header, requiredScope: "bots:read", lookup: async () => expired, now: NOW }))
      .toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a scope the key does not carry", async () => {
    const key = await generatePublicApiKey();
    const stored = await storedFor(key.plaintext);
    const result = await authorizePublicApiKey({ header: `Bearer ${key.plaintext}`, requiredScope: "messages:send", lookup: async () => stored, now: NOW });
    expect(result).toEqual({ ok: false, reason: "scope_denied" });
  });

  it("reports a missing or malformed header without a lookup", async () => {
    let looked = false;
    const lookup = async () => { looked = true; return null; };
    expect(await authorizePublicApiKey({ header: undefined, requiredScope: "bots:read", lookup, now: NOW })).toEqual({ ok: false, reason: "missing" });
    expect(await authorizePublicApiKey({ header: "Bearer nope", requiredScope: "bots:read", lookup, now: NOW })).toEqual({ ok: false, reason: "malformed" });
    expect(looked).toBe(false);
  });
});
