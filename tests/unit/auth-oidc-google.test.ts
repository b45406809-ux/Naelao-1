import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildGoogleAuthorizationRequest,
  decideAccountLink,
  exchangeGoogleCode,
  googleSignInEnabled,
  verifyGoogleIdToken,
} from "../../workers/spaces/src/oidc-google.js";

// D01.W8 OIDC Google sign-in for product users (spec D01 section, ordered item 8). Every provider call
// here is mocked: a test RSA key signs ID tokens, and fetch is injected. No network, no real credential.
// Staging T2 is Blocked: the Google OAuth client id and secret are not in the GitHub Actions secret
// inventory (spec §9.1 item 8).

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const REDIRECT = "https://shell.staging.example.com/api/oidc/google/callback";
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jsonB64 = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

let privateKey: CryptoKey;
let jwks: { keys: Array<Record<string, unknown>> };

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  privateKey = pair.privateKey;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  jwks = { keys: [{ ...jwk, kid: "kid-1", alg: "RS256", use: "sig" }] };
});

async function signIdToken(claims: Record<string, unknown>, options: { kid?: string; alg?: string } = {}): Promise<string> {
  const header = jsonB64({ alg: options.alg ?? "RS256", kid: options.kid ?? "kid-1", typ: "JWT" });
  const payload = jsonB64({
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: "google-sub-123",
    email: "person@example.com",
    email_verified: true,
    iat: Math.floor(NOW / 1000),
    exp: Math.floor(NOW / 1000) + 300,
    nonce: "nonce-abc",
    ...claims,
  });
  const signingInput = new TextEncoder().encode(`${header}.${payload}`);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, signingInput));
  return `${header}.${payload}.${b64url(sig)}`;
}

describe("authorization request (PKCE, state, nonce)", () => {
  it("builds a Google code flow with S256 PKCE and unguessable state and nonce", async () => {
    const req = await buildGoogleAuthorizationRequest({ clientId: CLIENT_ID, redirectUri: REDIRECT });
    const url = new URL(req.url);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toContain("openid");
    expect(url.searchParams.get("scope")).toContain("email");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe(req.state);
    expect(url.searchParams.get("nonce")).toBe(req.nonce);
    expect(req.state.length).toBeGreaterThanOrEqual(32);
    expect(req.nonce.length).toBeGreaterThanOrEqual(32);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(req.codeVerifier)));
    expect(url.searchParams.get("code_challenge")).toBe(b64url(digest));
  });

  it("never reuses state across requests", async () => {
    const a = await buildGoogleAuthorizationRequest({ clientId: CLIENT_ID, redirectUri: REDIRECT });
    const b = await buildGoogleAuthorizationRequest({ clientId: CLIENT_ID, redirectUri: REDIRECT });
    expect(a.state).not.toBe(b.state);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
  });
});

describe("code exchange (mocked provider)", () => {
  it("posts the code and PKCE verifier to the token endpoint through the injected fetch", async () => {
    const idToken = await signIdToken({});
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ id_token: idToken, token_type: "Bearer" }), { status: 200 })
    );
    const result = await exchangeGoogleCode({
      code: "auth-code-1", codeVerifier: "verifier-1", clientId: CLIENT_ID, clientSecret: "test-secret", redirectUri: REDIRECT,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(result.idToken).toBe(idToken);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(String(init?.body));
    expect(form.get("code")).toBe("auth-code-1");
    expect(form.get("code_verifier")).toBe("verifier-1");
    expect(form.get("grant_type")).toBe("authorization_code");
  });

  it("fails closed when the provider answers with an error", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 400 }));
    await expect(exchangeGoogleCode({
      code: "x", codeVerifier: "y", clientId: CLIENT_ID, clientSecret: "s", redirectUri: REDIRECT,
      fetchImpl: fetchMock as unknown as typeof fetch,
    })).rejects.toThrow("google_token_exchange_failed");
  });
});

describe("ID token verification", () => {
  const ctx = () => ({ clientId: CLIENT_ID, nonce: "nonce-abc", nowMs: NOW, jwks });

  it("accepts a correctly signed token with the expected claims", async () => {
    const claims = await verifyGoogleIdToken(await signIdToken({}), ctx());
    expect(claims.sub).toBe("google-sub-123");
    expect(claims.email).toBe("person@example.com");
  });

  it.each([
    ["wrong audience", { aud: "someone-else.apps.googleusercontent.com" }],
    ["wrong issuer", { iss: "https://evil.example" }],
    ["expired", { exp: Math.floor(NOW / 1000) - 3600 }],
    ["issued in the future", { iat: Math.floor(NOW / 1000) + 3600 }],
    ["wrong nonce (replay of another login)", { nonce: "other" }],
    ["unverified email", { email_verified: false }],
    ["missing subject", { sub: "" }],
  ])("rejects a token with %s", async (_label, overrides) => {
    await expect(verifyGoogleIdToken(await signIdToken(overrides), ctx())).rejects.toThrow();
  });

  it("rejects a tampered payload (signature does not match)", async () => {
    const token = await signIdToken({});
    const [h, , s] = token.split(".");
    const forged = `${h}.${jsonB64({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "attacker", email: "x@example.com", email_verified: true, exp: Math.floor(NOW / 1000) + 300, nonce: "nonce-abc" })}.${s}`;
    await expect(verifyGoogleIdToken(forged, ctx())).rejects.toThrow();
  });

  it("rejects alg none and an unknown key id", async () => {
    await expect(verifyGoogleIdToken(await signIdToken({}, { alg: "none" }), ctx())).rejects.toThrow();
    await expect(verifyGoogleIdToken(await signIdToken({}, { kid: "unknown" }), ctx())).rejects.toThrow();
  });
});

describe("account linking and enablement", () => {
  it("links by verified email to an existing product account, never by an unverified one", () => {
    expect(decideAccountLink({ emailVerified: true, existing: { id: "u1", suspended: false, erased: false } })).toEqual({ action: "link", userId: "u1" });
    expect(decideAccountLink({ emailVerified: true, existing: null })).toEqual({ action: "create" });
    expect(decideAccountLink({ emailVerified: false, existing: { id: "u1", suspended: false, erased: false } })).toEqual({ action: "reject", reason: "unverified_email" });
  });

  it("does not sign suspended or erased accounts in through Google", () => {
    expect(decideAccountLink({ emailVerified: true, existing: { id: "u1", suspended: true, erased: false } })).toEqual({ action: "reject", reason: "account_suspended" });
    expect(decideAccountLink({ emailVerified: true, existing: { id: "u1", suspended: false, erased: true } })).toEqual({ action: "reject", reason: "account_erased" });
  });

  it("is enabled only on staging with a configured client id", () => {
    expect(googleSignInEnabled({ ENVIRONMENT: "staging", GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID })).toBe(true);
    expect(googleSignInEnabled({ ENVIRONMENT: "production", GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID })).toBe(false);
    expect(googleSignInEnabled({ ENVIRONMENT: "staging" })).toBe(false);
  });
});
