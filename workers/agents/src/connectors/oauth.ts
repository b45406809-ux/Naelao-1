import { readBoundedResponseJson } from "@naelao/http";

/**
 * Generic OAuth2 + PKCE helpers for "Connect with X" connector flows (starting with Whop's
 * "Sign in with Whop" — a real, self-serve OAuth app, no invite needed; a completely separate
 * mechanism from provider-specific account APIs. Not provider-specific code — connectors with an `oauth` spec
 * in the catalogue reuses these same functions.
 *
 * Flow (mirrors the codebase's own stream-ticket precedent — a short-lived, single-use,
 * server-held ticket rather than putting any credential in a browser-navigable URL):
 *   1. POST /connectors/:platform/oauth/start (authenticated, JSON) generates a PKCE verifier/
 *      challenge pair, stores {verifier, spaceId, tenantId, returnUrl} in AGENT_CACHE keyed by a
 *      random ticket id (10-minute TTL — long enough for a human to click through Whop's consent
 *      screen), and returns {authorize_url} with that ticket id as the OAuth `state` param. The
 *      frontend does a REAL browser navigation to this URL — no Naelao credential ever appears
 *      in it, only an opaque, single-use ticket.
 *   2. Whop redirects the browser back to GET /connectors/:platform/oauth/callback?code=&state=
 *      (PUBLIC/unauthenticated — the ticket IS the auth, single-use, burned on first read). The
 *      callback exchanges the code server-side (holds the client secret), stores the resulting
 *      tokens in the vault, registers the MCP server, and 302s the browser to the caller's own
 *      return_url — the tokens never reach the browser at all.
 */

export interface PkcePair {
  verifier: string;
  challenge: string;
}

function base64url(bytes: Uint8Array): string {
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Generates a PKCE verifier (43-128 char, base64url of 32 random bytes) + its S256 challenge. */
export async function generatePkce(): Promise<PkcePair> {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64url(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64url(new Uint8Array(digest));
  return { verifier, challenge };
}

export interface OAuthTokens {
  access_token: string;
  refresh_token: string;
  /** Epoch millis. */
  expires_at: number;
}

/** Builds the authorize URL the browser is redirected to.
 *  Whop's live authorize endpoint REJECTS an `openid`-scoped request with no `nonce` param
 *  ("nonce is required for openid scope", confirmed live) — standard OIDC behavior, but not
 *  documented anywhere we found before hitting it. `nonce` is included whenever the scope list
 *  requests `openid`; harmless to omit for a connector whose scopes don't include it. */
export function buildAuthorizeUrl(params: {
  authorizeUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  codeChallenge: string;
  nonce?: string;
}): string {
  const u = new URL(params.authorizeUrl);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", params.clientId);
  u.searchParams.set("redirect_uri", params.redirectUri);
  u.searchParams.set("scope", params.scopes.join(" "));
  u.searchParams.set("state", params.state);
  u.searchParams.set("code_challenge", params.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (params.nonce && params.scopes.includes("openid")) u.searchParams.set("nonce", params.nonce);
  return u.toString();
}

/** Generates an opaque per-flow nonce for the `openid` scope's replay-protection param. Not
 *  currently verified against an `id_token` (this flow resolves identity via the userinfo
 *  endpoint, not by parsing an id_token) — a real, scoped gap, not silently claimed as complete;
 *  it's still generated and sent since Whop's authorize endpoint requires SOME value be present. */
export function generateNonce(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

const MAX_OAUTH_TOKEN_RESPONSE_BYTES = 64 * 1024;
const MAX_OAUTH_USERINFO_RESPONSE_BYTES = 16 * 1024;
const OAUTH_REQUEST_TIMEOUT_MS = 15_000;

async function parseTokenResponse(resp: Response, operation: "exchange" | "refresh"): Promise<TokenResponse & { access_token: string; refresh_token: string }> {
  let json: TokenResponse;
  try {
    json = await readBoundedResponseJson(resp, MAX_OAUTH_TOKEN_RESPONSE_BYTES);
  } catch {
    if (resp.ok) throw new Error(`OAuth token ${operation} returned an invalid or oversized response`);
    json = {};
  }
  if (!resp.ok) {
    const detail = [json.error, json.error_description].filter((value): value is string => typeof value === "string").map((value) => value.slice(0, 200)).join(" ");
    throw new Error(`OAuth token ${operation} failed: ${resp.status}${detail ? ` ${detail}` : ""}`);
  }
  const accessToken = json.access_token;
  const refreshToken = json.refresh_token;
  if (typeof accessToken !== "string" || accessToken.length === 0 || accessToken.length > 16_384 ||
      typeof refreshToken !== "string" || refreshToken.length === 0 || refreshToken.length > 16_384 ||
      (json.expires_in !== undefined && (!Number.isSafeInteger(json.expires_in) || json.expires_in <= 0 || json.expires_in > 31_536_000))) {
    throw new Error(`OAuth token ${operation} returned invalid token fields`);
  }
  return { ...json, access_token: accessToken, refresh_token: refreshToken };
}

/** Exchanges an authorization code for tokens (server-to-server; holds the client secret). */
export async function exchangeCodeForTokens(params: {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<OAuthTokens> {
  const resp = await fetch(params.tokenUrl, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri,
    }),
    signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
  });
  const json = await parseTokenResponse(resp, "exchange");
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_at: Date.now() + (json.expires_in ?? 3600) * 1000,
  };
}

/** Refreshes an access token. Whop's refresh tokens ROTATE on each use — always persist the new
 *  refresh_token returned here, never reuse the old one. */
export async function refreshTokens(params: {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<OAuthTokens> {
  const resp = await fetch(params.tokenUrl, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: params.clientId,
      client_secret: params.clientSecret,
      refresh_token: params.refreshToken,
    }),
    signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
  });
  const json = await parseTokenResponse(resp, "refresh");
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_at: Date.now() + (json.expires_in ?? 3600) * 1000,
  };
}

interface UserinfoResponse {
  sub?: string;
}

/** Resolves the connecting account's stable OpenID Connect `sub` from a userinfo endpoint.
 *  Best-effort: returns null on any non-2xx response or malformed body rather than throwing — a
 *  failed identity lookup must never block the underlying connection from completing. */
export async function fetchOAuthIdentity(userinfoUrl: string, accessToken: string): Promise<string | null> {
  try {
    const resp = await fetch(userinfoUrl, { redirect: "manual", headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS) });
    if (!resp.ok) return null;
    const json = await readBoundedResponseJson<UserinfoResponse>(resp, MAX_OAUTH_USERINFO_RESPONSE_BYTES);
    return typeof json.sub === "string" && json.sub.length <= 512 ? json.sub : null;
  } catch {
    return null;
  }
}

interface OAuthAccountLink {
  spaceId: string;
  connectedAt: number;
}

function oauthAccountKey(tenantId: string, platform: string, subject: string): string {
  return `connector-oauth-account:${tenantId}:${platform}:${subject}`;
}

/**
 * Records `spaceId` against the real-world account `subject` (e.g. a Whop user's OIDC `sub`) and
 * reports any OTHER space under this tenant already linked to the same account — a soft signal
 * that two "different" businesses may in fact be reading/reporting on the same underlying
 * account, useful for warning a builder, never for blocking the connection (no server-enforced
 * isolation exists for a BYO account the way it does for the platform-provisioned wallet rail).
 * KV-backed (eventual consistency, no TTL — this is a best-effort UX signal, not a security
 * boundary, so the ~60s propagation window CLAUDE.md warns about for rate limiting doesn't apply).
 */
export async function linkOAuthAccountAndCheckDuplicate(
  kv: KVNamespace,
  tenantId: string,
  platform: string,
  subject: string,
  spaceId: string
): Promise<{ otherSpaceId: string | null }> {
  const key = oauthAccountKey(tenantId, platform, subject);
  const raw = await kv.get(key);
  let links: OAuthAccountLink[] = [];
  if (raw) {
    try {
      links = JSON.parse(raw) as OAuthAccountLink[];
    } catch {
      links = [];
    }
  }
  const other = links.find((l) => l.spaceId !== spaceId) ?? null;
  if (!links.some((l) => l.spaceId === spaceId)) {
    links.push({ spaceId, connectedAt: Date.now() });
    await kv.put(key, JSON.stringify(links));
  }
  return { otherSpaceId: other?.spaceId ?? null };
}

export interface OAuthTicket {
  verifier: string;
  spaceId: string;
  tenantId: string;
  userId: string;
  returnUrl: string;
  platform: string;
  extensionConnection?: { projectId: string; installationId: string; extensionId: string; connectionId: string };
}

const TICKET_TTL_SECONDS = 600;

export function oauthTicketKey(ticket: string): string {
  return `connector-oauth-ticket:${ticket}`;
}

export async function issueOAuthTicket(kv: KVNamespace, data: OAuthTicket): Promise<string> {
  const ticket = crypto.randomUUID();
  await kv.put(oauthTicketKey(ticket), JSON.stringify(data), { expirationTtl: TICKET_TTL_SECONDS });
  return ticket;
}

/** Single-use, atomically (D11.M4.1): two callbacks can both read the ticket from KV, so the first
 *  INSERT in D1 decides which one redeems it. Only a hash of the ticket is stored. */
export async function consumeOAuthTicket(kv: KVNamespace, ticket: string, db: D1Database): Promise<OAuthTicket | null> {
  const raw = await kv.get(oauthTicketKey(ticket));
  if (!raw) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ticket));
  const claim = await db.prepare("INSERT OR IGNORE INTO processed_webhook_events (provider, event_id, event_type) VALUES ('connector_oauth_state', ?, 'consume')")
    .bind(Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")).run();
  if ((claim.meta?.changes ?? 0) === 0) return null;
  await kv.delete(oauthTicketKey(ticket));
  try {
    return JSON.parse(raw) as OAuthTicket;
  } catch {
    return null;
  }
}
