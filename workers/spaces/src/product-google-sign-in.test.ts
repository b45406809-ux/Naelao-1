import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { errorResponse } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { isProductGoogleLoginAvailable, registerProductEndUserRoutes, type ProductEndUserRoutesEnv } from "./product-end-user-routes.js";

const SCHEMA = [
  `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', config_json TEXT);`,
  `CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, spacetype_id TEXT NOT NULL, status TEXT NOT NULL, config_json TEXT, product_slug TEXT);`,
  `CREATE TABLE product_end_users (product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, email TEXT, display_name TEXT, password_hash TEXT, email_verified_at TEXT, suspended_at TEXT, deleted_at TEXT, erasure_started_at TEXT, first_seen_at TEXT, last_seen_at TEXT, PRIMARY KEY (product_space_id, end_user_id));`,
  `CREATE TABLE password_reset_tokens (id TEXT PRIMARY KEY, product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);`,
  `CREATE TABLE email_verification_tokens (id TEXT PRIMARY KEY, product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);`,
];
const CONFIG = '{"productConfig":{"authProvider":{"provider":"naelao-native"}}}';
const b64url = (bytes: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof bytes === "string" ? bytes : new Uint8Array(bytes)).toString("base64url");
const sha256Hex = async (value: string) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toString("hex");

let keys: CryptoKeyPair;
let jwk: JsonWebKey & { kid?: string };
beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  jwk = { ...await crypto.subtle.exportKey("jwk", keys.publicKey) as JsonWebKey, kid: "k1" };
});
afterEach(() => vi.unstubAllGlobals());

async function idToken(claims: Record<string, unknown>) {
  const body = `${b64url(JSON.stringify({ alg: "RS256", kid: "k1" }))}.${b64url(JSON.stringify(claims))}`;
  return `${body}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(body)))}`;
}

function harness() {
  const db = createFakeD1(SCHEMA);
  db.db.exec(readFileSync(new URL("../../../infra/migrations/0227_product_account_recovery_generation_and_email_outbox.sql", import.meta.url), "utf8"));
  db.db.exec(`INSERT INTO spaces (id, tenant_id, config_json) VALUES ('product', 'tenant', '${CONFIG}')`);
  db.db.exec(`INSERT INTO products (id, tenant_id, spacetype_id, status, config_json, product_slug) VALUES ('product', 'tenant', 'launchpad', 'active', '${CONFIG}', 'launchpad')`);
  const sessions: { auth_provider: string; security_generation: number }[] = [];
  const env = {
    PLATFORM_DB: db, PLATFORM_SECRET: "secret", ENVIRONMENT: "staging",
    GOOGLE_OAUTH_CLIENT_ID: "client", GOOGLE_OAUTH_CLIENT_SECRET: "shh", GOOGLE_OAUTH_REDIRECT_URI: "https://shell.test/auth/google/callback",
    PRODUCT_USER_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      sessions.push(await request.json());
      return Response.json({ session_id: "s", session_token: "nps_test", expires_at: "2099-01-01T00:00:00Z" }, { status: 201 });
    } }) },
  } as unknown as ProductEndUserRoutesEnv;
  const app = new Hono();
  registerProductEndUserRoutes(app);
  app.onError((error) => errorResponse(error, "test"));
  const post = (path: string, body: unknown) =>
    app.request(`/spaces/product/end-users/google/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
  const user = (email: string) => db.db.prepare("SELECT * FROM product_end_users WHERE email = ?").get(email) as Record<string, unknown> | undefined;
  return { db, env, post, user, sessions };
}

async function signIn(h: ReturnType<typeof harness>, claims: Record<string, unknown> = {}, over: { binding?: string } = {}) {
  const started = await (await h.post("start", { binding_hash: await sha256Hex("tab-secret") })).json() as { url: string; state: string };
  const nonce = new URL(started.url).searchParams.get("nonce");
  const now = Math.floor(Date.now() / 1000);
  const token = await idToken({ iss: "https://accounts.google.com", aud: "client", sub: "g-1", email: "Olive@Example.com", email_verified: true, nonce, iat: now, exp: now + 300, name: "Olive", ...claims });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => String(input).includes("/token")
    ? Response.json({ id_token: token })
    : Response.json({ keys: [jwk] })));
  return h.post("complete", { code: "c", state: started.state, binding: over.binding ?? "tab-secret" });
}

describe("Google sign-in for product users (D01.W8)", () => {
  it("is offered only on staging with both client values and a redirect address", async () => {
    const { env } = harness();
    await expect(isProductGoogleLoginAvailable(env, "product", "naelao-native")).resolves.toBe(true);
    await expect(isProductGoogleLoginAvailable({ ...env, ENVIRONMENT: "production" }, "product", "naelao-native")).resolves.toBe(false);
    await expect(isProductGoogleLoginAvailable({ ...env, GOOGLE_OAUTH_CLIENT_SECRET: undefined }, "product", "naelao-native")).resolves.toBe(false);
  });

  it("works for a product without a root Space row, and stays off for an air-gapped one", async () => {
    const h = harness();
    h.db.db.exec("DELETE FROM spaces");
    await expect(isProductGoogleLoginAvailable(h.env, "product", "naelao-native")).resolves.toBe(true);
    h.db.db.exec(`UPDATE products SET config_json='{"productConfig":{"compliance":{"airGappedOnly":true}}}'`);
    await expect(isProductGoogleLoginAvailable(h.env, "product", "naelao-native")).resolves.toBe(false);
  });

  it("creates a verified account with no password", async () => {
    const h = harness();
    const response = await signIn(h);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ session_token: "nps_test" });
    expect(h.user("olive@example.com")).toMatchObject({ password_hash: null, display_name: "Olive" });
    expect(h.user("olive@example.com")?.email_verified_at).toBeTruthy();
  });

  it("removes an unproven password and old sessions before linking", async () => {
    const h = harness();
    h.db.db.exec("INSERT INTO product_end_users (product_space_id, end_user_id, email, password_hash) VALUES ('product', 'squatted', 'olive@example.com', 'someone-elses')");
    expect((await signIn(h)).status).toBe(200);
    expect(h.user("olive@example.com")).toMatchObject({ end_user_id: "squatted", password_hash: null, security_generation: 1 });
    expect(h.sessions).toEqual([{ auth_provider: "google", security_generation: 1 }]);
  });

  it("keeps the password of an account that had already proved the address", async () => {
    const h = harness();
    h.db.db.exec("INSERT INTO product_end_users (product_space_id, end_user_id, email, password_hash, email_verified_at) VALUES ('product', 'mine', 'olive@example.com', 'kept', '2026-01-01')");
    expect((await signIn(h)).status).toBe(200);
    expect(h.user("olive@example.com")).toMatchObject({ password_hash: "kept", security_generation: 0 });
  });

  it.each([
    ["another tab's secret", {}, { binding: "not-mine" }],
    ["an unverified Google address", { email_verified: false }, {}],
    ["a token for another app", { aud: "other" }, {}],
    ["a replayed nonce", { nonce: "old" }, {}],
  ])("refuses %s", async (_name, claims, over) => {
    const h = harness();
    expect((await signIn(h, claims, over)).status).toBe(401);
    expect(h.user("olive@example.com")).toBeUndefined();
    expect(h.sessions).toEqual([]);
  });

  it("never signs a suspended account in", async () => {
    const h = harness();
    h.db.db.exec("INSERT INTO product_end_users (product_space_id, end_user_id, email, suspended_at) VALUES ('product', 'gone', 'olive@example.com', '2026-01-01')");
    expect((await signIn(h)).status).toBe(401);
    expect(h.sessions).toEqual([]);
  });
});
