// D01.W8: Google OpenID Connect sign-in for product end users. Staging only until the owner approves
// production (spec D01.W8). The module is provider-agnostic in shape and takes fetch and JWKS as inputs,
// so tests run against a mocked provider and never touch the network.
//
// Consumer: the google/start and google/complete routes in product-end-user-routes.ts.

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLOCK_SKEW_SECONDS = 60;
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const TIMEOUT_MS = 10_000;

export interface GoogleEnv {
  ENVIRONMENT?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
}

export function googleSignInEnabled(env: GoogleEnv): boolean {
  return env.ENVIRONMENT === "staging" && typeof env.GOOGLE_OAUTH_CLIENT_ID === "string" && env.GOOGLE_OAUTH_CLIENT_ID.length > 0;
}

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function fromB64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("invalid_base64url");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export interface GoogleAuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** Generates state, nonce and a PKCE verifier. The caller keeps them server-side until the callback. */
export async function buildGoogleAuthorizationRequest(input: { clientId: string; redirectUri: string }): Promise<GoogleAuthorizationRequest> {
  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier))));
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), state, nonce, codeVerifier };
}

export async function exchangeGoogleCode(input: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl: typeof fetch;
}): Promise<{ idToken: string }> {
  const response = await input.fetchImpl(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: input.code,
      code_verifier: input.codeVerifier,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      grant_type: "authorization_code",
    }).toString(),
  });
  if (!response.ok) throw new Error("google_token_exchange_failed");
  const body = (await response.json()) as { id_token?: unknown };
  if (typeof body.id_token !== "string") throw new Error("google_token_exchange_failed");
  return { idToken: body.id_token };
}

/** Google's current signing keys, for verifyGoogleIdToken. */
export async function fetchGoogleSigningKeys(fetchImpl: typeof fetch): Promise<{ keys: Jwk[] }> {
  const response = await fetchImpl(JWKS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error("google_keys_unavailable");
  return (await response.json()) as { keys: Jwk[] };
}

export interface GoogleIdClaims {
  sub: string;
  email: string;
  name?: string;
}

interface Jwk {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
  alg?: string;
}

export async function verifyGoogleIdToken(
  idToken: string,
  input: { clientId: string; nonce: string; nowMs: number; jwks: { keys: Jwk[] } }
): Promise<GoogleIdClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("invalid_id_token");
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];
  const header = JSON.parse(new TextDecoder().decode(fromB64url(headerPart))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256") throw new Error("unsupported_alg");
  const jwk = input.jwks.keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk || typeof jwk.n !== "string" || typeof jwk.e !== "string") throw new Error("unknown_key");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(sigPart), signed);
  if (!valid) throw new Error("bad_signature");

  const claims = JSON.parse(new TextDecoder().decode(fromB64url(payloadPart))) as Record<string, unknown>;
  const nowS = Math.floor(input.nowMs / 1000);
  if (typeof claims.iss !== "string" || !ISSUERS.has(claims.iss)) throw new Error("bad_issuer");
  if (claims.aud !== input.clientId) throw new Error("bad_audience");
  if (claims.azp !== undefined && claims.azp !== input.clientId) throw new Error("bad_authorized_party");
  if (typeof claims.exp !== "number" || nowS - CLOCK_SKEW_SECONDS >= claims.exp) throw new Error("expired");
  if (typeof claims.iat === "number" && claims.iat > nowS + CLOCK_SKEW_SECONDS) throw new Error("issued_in_future");
  if (claims.nonce !== input.nonce) throw new Error("bad_nonce");
  if (claims.email_verified !== true && claims.email_verified !== "true") throw new Error("unverified_email");
  if (typeof claims.sub !== "string" || claims.sub.length === 0) throw new Error("missing_subject");
  if (typeof claims.email !== "string" || claims.email.length === 0) throw new Error("missing_email");
  return { sub: claims.sub, email: claims.email, ...(typeof claims.name === "string" ? { name: claims.name } : {}) };
}

export type LinkDecision =
  | { action: "link"; userId: string }
  | { action: "create" }
  | { action: "reject"; reason: "unverified_email" | "account_suspended" | "account_erased" };

/** Links only by a verified email, and never signs a suspended or erased account in. */
export function decideAccountLink(input: {
  emailVerified: boolean;
  existing: { id: string; suspended: boolean; erased: boolean } | null;
}): LinkDecision {
  if (!input.emailVerified) return { action: "reject", reason: "unverified_email" };
  if (!input.existing) return { action: "create" };
  if (input.existing.erased) return { action: "reject", reason: "account_erased" };
  if (input.existing.suspended) return { action: "reject", reason: "account_suspended" };
  return { action: "link", userId: input.existing.id };
}
