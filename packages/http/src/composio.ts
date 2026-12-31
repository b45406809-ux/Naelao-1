// D11.8.11: the one Composio client, used by the MCP hub (tool calls) and the agents worker (connect and
// app directory).
import { readBoundedResponseJson, readBoundedResponseText } from "./bounded-response.js";

const API_BASE = "https://backend.composio.dev/api/v3";
const MAX_COMPOSIO_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_PROVIDER_JSON_BYTES = 4 * 1024 * 1024;

export interface ComposioEnv { COMPOSIO_API_KEY?: string }

function key(env: ComposioEnv): string {
  if (!env.COMPOSIO_API_KEY) throw new Error("Composio is not configured");
  return env.COMPOSIO_API_KEY;
}

async function responseJson(response: Response, maximumBytes = MAX_COMPOSIO_RESPONSE_BYTES): Promise<Record<string, unknown>> {
  if (!response.ok) {
    const body = await readBoundedResponseJson<Record<string, unknown>>(response, 8 * 1024).catch(() => ({} as Record<string, unknown>));
    throw new Error(String(body["message"] ?? body["error"] ?? `Composio returned ${response.status}`));
  }
  let body: Record<string, unknown>;
  try {
    body = await readBoundedResponseJson(response, maximumBytes);
  } catch {
    throw new Error("Composio returned an invalid or oversized response");
  }
  return body;
}

/** Create a Composio-hosted authorization link without exposing the platform API key. */
export async function createHostedOAuthLink(env: ComposioEnv, input: {
  authConfigId: string; userId: string; callbackUrl: string;
}): Promise<{ authorizationUrl: string; connectionId?: string }> {
  const response = await fetch(`${API_BASE}/connected_accounts/link`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key(env) },
    body: JSON.stringify({ auth_config_id: input.authConfigId, user_id: input.userId, callback_url: input.callbackUrl }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await responseJson(response, 64 * 1024);
  const authorizationUrl = String(body["redirect_url"] ?? body["connection_url"] ?? "");
  if (!authorizationUrl) throw new Error("Composio did not return an authorization URL");
  const connectionId = body["connected_account_id"] ?? body["connection_id"];
  return { authorizationUrl, ...(connectionId ? { connectionId: String(connectionId) } : {}) };
}

/** Execute one JIT action against an already connected SaaS account. */
export async function executeComposioAction(env: ComposioEnv, input: {
  connectionId: string; action: string; arguments?: Record<string, unknown>;
}): Promise<unknown> {
  const response = await fetch(`${API_BASE}/tools/execute/${encodeURIComponent(input.action)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key(env) },
    body: JSON.stringify({ connected_account_id: input.connectionId, arguments: input.arguments ?? {} }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await responseJson(response);
  if (body["successful"] === false) throw new Error(String(body["error"] ?? "Composio action failed"));
  return body["data"];
}

// ── D11.8.11: the router's tool-call and tool-listing paths use this module too ──────────────────────

export interface ComposioToolCallResult {
  result?: unknown;
  error?: string;
  /** Composio's status and error slug. Fixed identifiers only, so it is safe to log. */
  code?: string;
}

/** Runs one tool on a connected account. Never throws: failures come back as `error`. */
export async function composioToolCall(
  connectionId: string,
  toolName: string,
  input: Record<string, unknown>,
  apiKey: string,
): Promise<ComposioToolCallResult> {
  // The connection's own user id, as Composio holds it: never a value from the request. Some projects refuse
  // a call without it. Looked up before the call, so a tool is only ever sent once.
  const userId = await holderOf(connectionId, apiKey);
  const resp = await fetch(`${API_BASE}/tools/execute/${encodeURIComponent(toolName)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({ connected_account_id: connectionId, arguments: input, ...(userId ? { user_id: userId } : {}) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    const text = await readBoundedResponseText(resp, 8 * 1024).catch(() => "");
    const slug = /"(?:slug|error_code)"\s*:\s*"([A-Za-z][A-Za-z0-9_]{2,80})"/.exec(text)?.[1];
    return { error: `Composio returned ${resp.status}: ${text.slice(0, 200)}`, code: `${resp.status}${slug ? ` ${slug}` : ""}` };
  }
  let data: { data?: unknown; error?: string | null; successful?: boolean };
  try {
    data = await readBoundedResponseJson(resp, MAX_PROVIDER_JSON_BYTES);
  } catch {
    return { error: "Composio returned an invalid or oversized response" };
  }
  if (data.error) return { error: data.error };
  // A 200 whose `successful` is false is still a failure: the upstream app rejected the action.
  if (data.successful === false) return { error: "Composio reported the tool call as unsuccessful" };
  return { result: data.data };
}

/** Who holds a connection does not change, and asking before every call added a round trip to each of 100 searches.
 *  Only an answer is kept; a failed lookup is asked again next time. */
const holders = new Map<string, { userId: string; until: number }>();
const HOLDER_KEPT_MS = 5 * 60_000, MOST_HOLDERS = 500;

async function holderOf(connectionId: string, apiKey: string): Promise<string> {
  const key = `${apiKey}\n${connectionId}`;
  const kept = holders.get(key);
  if (kept && kept.until > Date.now()) return kept.userId;
  const held = (await composioAccount(connectionId, apiKey))?.user_id;
  if (typeof held !== "string" || !held) return "";
  if (holders.size >= MOST_HOLDERS) holders.delete(holders.keys().next().value!);
  holders.set(key, { userId: held, until: Date.now() + HOLDER_KEPT_MS });
  return held;
}

/** A connected account as Composio holds it, or null when it cannot be read. */
async function composioAccount(connectionId: string, apiKey: string): Promise<{ user_id?: unknown; toolkit?: { slug?: string } } | null> {
  try {
    const resp = await fetch(`${API_BASE}/connected_accounts/${encodeURIComponent(connectionId)}`, {
      headers: { "x-api-key": apiKey }, signal: AbortSignal.timeout(15_000),
    });
    return resp.ok ? await readBoundedResponseJson(resp, MAX_PROVIDER_JSON_BYTES) : null;
  } catch {
    return null;
  }
}

/** Lists the tools of a connected account's toolkit. v3 lists by toolkit, so the account is resolved first. */
export async function composioListTools(connectionId: string, apiKey: string): Promise<{ tools: unknown[] }> {
  const acct = await composioAccount(connectionId, apiKey);
  if (!acct) return { tools: [] };
  const toolkitSlug = acct.toolkit?.slug;
  if (!toolkitSlug) return { tools: [] };
  const resp = await fetch(`${API_BASE}/tools?toolkit_slug=${encodeURIComponent(toolkitSlug)}&limit=100`, {
    headers: { "x-api-key": apiKey }, signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) return { tools: [] };
  const data = await readBoundedResponseJson<{ items?: unknown[] }>(resp, MAX_PROVIDER_JSON_BYTES);
  return { tools: data.items ?? [] };
}

// ── D11.M3.1 per-user connected accounts ─────────────────────────────────────────────────────────────

/** Personal connections belong to one member of one Space. The id is derived on the server, never taken from a client. */
export function personalComposioUserId(spaceId: string, callerUserId: string): string {
  if (!spaceId || !callerUserId) throw new Error("composio_caller_required");
  return `naelao-user:${spaceId}:${callerUserId}`;
}

/** Business connections belong to the Space as a whole. */
export function spaceComposioUserId(spaceId: string): string {
  if (!spaceId) throw new Error("composio_caller_required");
  return `naelao-space:${spaceId}`;
}

// ── Connect links, status and the app directory ──────────────────────────────────────────────

/**
 * Composio "Connect Link" hosted-auth helpers — the mechanism behind a real "click Install"
 * connector experience (Claude/ChatGPT-style bundled connectors), for any of Composio's 500+
 * app toolkits (Twitter/X, LinkedIn, Instagram, TikTok, HubSpot, Google Ads, …).
 *
 * Unlike the bespoke per-platform OAuth2+PKCE flow in oauth.ts (Whop's own bring-your-account
 * app), Composio HOSTS the entire OAuth dance itself: Naelao holds one platform Composio API key
 * (mcp-hub's COMPOSIO_API_KEY, already wired — see catalogue.ts's header), creates a per-space
 * "connected account" against a pre-registered Composio "Auth Config" for the target app, and
 * sends the builder to Composio's own hosted consent page. Composio returns the browser to a
 * callback URL we control; the underlying OAuth token NEVER reaches Naelao — mcp-hub's tool-call
 * proxy references the connection by id only (resolveProviderApiKey / composioToolCall in
 * mcp-hub/src/index.ts), so there is no credential to vault on our side.
 *
 * `user_id` maps 1:1 to a Naelao space ("one Composio connected account per business"), namespaced
 * `naelao-space:{spaceId}` so Composio's own account listing is legible when Naelao support looks
 * at it. `auth_config_id` is NOT derivable from an app slug — it identifies a pre-created Composio
 * "Auth Config" (client id/secret + scopes registered once in the Composio dashboard) and is
 * supplied per connector via an env var name (ConnectorComposioSpec.auth_config_id_env), same
 * "env var NAME never a value in code" precedent as Whop's OAuth client id/secret.
 *
 * NOTE ON API SHAPE: Composio's REST base is `https://backend.composio.dev/api/v3`. The
 * documented SDK method is `composio.connectedAccounts.link(userId, authConfigId, {callbackUrl})`
 * (composio.dev/docs — Connected Accounts, 2026-07). The exact JSON field names of the raw REST
 * response were not exercised against a live API key in this pass (Composio's own docs pages
 * aren't fetchable unauthenticated) — both functions below check a small set of plausible field
 * names (snake_case and camelCase, optionally nested under `data`) rather than assuming one, and
 * throw an honest, specific error if none match. Confirm/narrow this once a real
 * `COMPOSIO_API_KEY` + Auth Config are provisioned, the same "verify once real access exists"
 * precedent as Whop's KYC field-name handling (CLAUDE.md item 51).
 */

const COMPOSIO_API_BASE = "https://backend.composio.dev/api/v3";
const MAX_LINK_RESPONSE_BYTES = 2 * 1024 * 1024;

function pick(obj: Record<string, unknown> | undefined, ...keys: string[]): string {
  if (!obj) return "";
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v) return v;
  }
  return "";
}

export interface ComposioLinkResult {
  redirect_url: string;
  connection_id: string;
}

/** Initiates a hosted Composio connection for one space. Never throws on a network/HTTP error
 *  silently — the caller (the /provider-connect/start route) surfaces a clear error to the
 *  builder rather than redirecting them into a broken flow. */
export async function startComposioLink(params: {
  apiKey: string;
  /** Another account of an app this user already has one of. */
  another?: boolean;
  spaceId: string;
  authConfigId: string;
  callbackUrl: string;
  /** Set for a shared Project's own account, which is kept apart from the Space's. */
  projectId?: string;
}): Promise<ComposioLinkResult> {
  const resp = await fetch(`${COMPOSIO_API_BASE}/connected_accounts/link`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": params.apiKey },
    body: JSON.stringify({
      user_id: params.projectId ? `naelao-project:${params.spaceId}:${params.projectId}` : `naelao-space:${params.spaceId}`,
      auth_config_id: params.authConfigId,
      callback_url: params.callbackUrl,
      ...(params.another ? { allow_multiple: true } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  let json: Record<string, unknown>;
  try {
    json = await readBoundedResponseJson(resp, MAX_LINK_RESPONSE_BYTES);
  } catch {
    if (resp.ok) throw new Error("Composio returned an invalid or oversized response");
    json = {};
  }
  if (!resp.ok) {
    const msg = pick(json, "error", "message") || `Composio connect-link failed: ${resp.status}`;
    throw new Error(msg);
  }
  const data = (json["data"] as Record<string, unknown> | undefined) ?? json;
  const redirectUrl = pick(data, "redirect_url", "redirectUrl");
  // Composio's own SDK source (composio/core/models/connected_accounts.py) confirms the real REST
  // response carries `connected_account_id` (snake_case, top-level) — preferred first; the other
  // names stay as defensive fallbacks in case a future API version reshapes this.
  const connectionId = pick(data, "connected_account_id", "connectedAccountId", "id", "connection_id");
  if (!redirectUrl || !connectionId) {
    throw new Error(
      "Composio connect-link response did not include a redirect_url/id — unexpected response shape, confirm against live API"
    );
  }
  return { redirect_url: redirectUrl, connection_id: connectionId };
}

export type ComposioConnectionStatus = "ACTIVE" | "INITIATED" | "FAILED" | "EXPIRED" | "REVOKED" | "UNKNOWN";

/** Polls the connection's real status rather than trusting the callback redirect alone — the
 *  return redirect proves the browser came back, not that the connection actually activated
 *  (same principle CLAUDE.md item 49 applied to Stripe Connect's charges_enabled poll). */
/** Removes a connected account at Composio, which drops its tokens there. */
export async function deleteComposioConnection(apiKey: string, connectionId: string): Promise<boolean> {
  const resp = await fetch(`${COMPOSIO_API_BASE}/connected_accounts/${encodeURIComponent(connectionId)}`, {
    method: "DELETE", headers: { "x-api-key": apiKey }, signal: AbortSignal.timeout(15_000),
  });
  return resp.ok || resp.status === 404;
}

export async function getComposioConnectionStatus(apiKey: string, connectionId: string): Promise<ComposioConnectionStatus> {
  const resp = await fetch(`${COMPOSIO_API_BASE}/connected_accounts/${encodeURIComponent(connectionId)}`, {
    headers: { "x-api-key": apiKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) return "UNKNOWN";
  const json = await readBoundedResponseJson<Record<string, unknown>>(resp, MAX_LINK_RESPONSE_BYTES).catch(() => ({} as Record<string, unknown>));
  const data = (json["data"] as Record<string, unknown> | undefined) ?? json;
  const status = pick(data, "status").toUpperCase();
  if (status === "ACTIVE" || status === "ENABLED") return "ACTIVE";
  if (status === "INITIATED" || status === "PENDING" || status === "INITIALIZING") return "INITIATED";
  if (status === "FAILED" || status === "ERROR") return "FAILED";
  if (status === "EXPIRED") return "EXPIRED";
  // REVOKED is a real, distinct Composio status (the end user disconnected the app on the
  // provider's side after it was once active) — surfaced as its own reason to the builder
  // (`connection_revoked`) rather than being lumped into the generic UNKNOWN/FAILED buckets.
  if (status === "REVOKED") return "REVOKED";
  return "UNKNOWN";
}

// ── Directory: every app Composio can reach, not just the ones we curated ─────────────────────
//
// CONNECTOR_CATALOGUE is a hand-written list — good for the handful of apps a Launchpad business
// is steered toward, useless as an answer to "what CAN I connect?". Composio brokers 500+ app
// toolkits, and a user has no way to discover them from a file they can't see.
//
// The thing that used to make listing them pointless was `auth_config_id_env`: our connect flow
// needed a pre-registered Auth Config per app, created by hand in Composio's dashboard, so a
// listed-but-unconfigured app would have been a Connect button that 503s. `use_composio_managed_auth`
// removes that — Composio will run the OAuth dance with ITS OWN registered app credentials, and
// the auth config can be created over the API on first use. So every listed toolkit is genuinely
// connectable, and the curated list becomes a recommendation rather than a boundary.

/** Composio's auth-config API moved to v3.1 while toolkits stayed on v3 (their own reference
 *  docs, 2026-08). Keeping both explicit rather than assuming one base for everything. */
const COMPOSIO_API_V31 = "https://backend.composio.dev/api/v3.1";

export interface ComposioToolkit {
  slug: string;
  name: string;
  description?: string;
  logo?: string;
  categories: string[];
  /** "OAUTH2", "API_KEY", … when Composio reports it. Absent when it doesn't. */
  auth_scheme?: string;
}

export interface ComposioToolkitPage {
  toolkits: ComposioToolkit[];
  next_cursor?: string;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (typeof x === "string" ? x : typeof x === "object" && x ? pick(x as Record<string, unknown>, "slug", "name", "id") : ""))
    .filter((s): s is string => Boolean(s));
}

/**
 * One page of Composio's toolkit directory. Parsed defensively (same posture as the rest of this
 * file — see the header): a toolkit whose slug we can't read is skipped rather than surfaced as a
 * broken Connect button.
 */
export async function listComposioToolkits(params: {
  apiKey: string;
  search?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
  /**
   * Composio's own documented ordering. `usage` ranks by how much its whole user base actually
   * reaches for a toolkit, which is a far better first page than the alphabetical default — that
   * opened the directory on "0codekit" and buried Gmail several hundred entries down.
   */
  sort?: "usage" | "alphabetically" | undefined;
}): Promise<ComposioToolkitPage> {
  const url = new URL(`${COMPOSIO_API_BASE}/toolkits`);
  if (params.search) url.searchParams.set("search", params.search);
  if (params.sort) url.searchParams.set("sort_by", params.sort);
  if (params.cursor) url.searchParams.set("cursor", params.cursor);
  url.searchParams.set("limit", String(Math.min(Math.max(params.limit ?? 50, 1), 100)));

  const resp = await fetch(url.toString(), {
    headers: { "x-api-key": params.apiKey },
    signal: AbortSignal.timeout(15_000),
  });
  let json: Record<string, unknown>;
  try {
    json = await readBoundedResponseJson(resp, MAX_LINK_RESPONSE_BYTES);
  } catch {
    if (resp.ok) throw new Error("Composio returned an invalid or oversized response");
    json = {};
  }
  if (!resp.ok) {
    throw new Error(pick(json, "error", "message") || `Composio toolkit listing failed: ${resp.status}`);
  }
  const items = (Array.isArray(json["items"]) ? json["items"] : Array.isArray(json["data"]) ? json["data"] : []) as Array<
    Record<string, unknown>
  >;
  const toolkits: ComposioToolkit[] = [];
  for (const raw of items) {
    const slug = pick(raw, "slug", "key", "name_slug");
    if (!slug) continue;
    const meta = (raw["meta"] as Record<string, unknown> | undefined) ?? raw;
    const description = pick(meta, "description", "short_description");
    const logo = pick(meta, "logo", "logo_url", "logoUrl", "icon");
    const authScheme = pick(raw, "auth_scheme", "authScheme") || strArray(raw["auth_schemes"])[0] || "";
    toolkits.push({
      slug,
      name: pick(raw, "name") || slug,
      ...(description ? { description } : {}),
      ...(logo ? { logo } : {}),
      categories: strArray(meta["categories"] ?? raw["categories"]),
      ...(authScheme ? { auth_scheme: authScheme } : {}),
    });
  }
  const nextCursor = pick(json, "next_cursor", "nextCursor");
  return { toolkits, ...(nextCursor ? { next_cursor: nextCursor } : {}) };
}

/**
 * One toolkit by its exact slug.
 *
 * Distinct from searching for it: `search` matches names and descriptions, so asking for
 * "instagram" can return a page of adjacent tools with the one we actually want past the limit.
 * That is precisely how the curated logo lookup silently missed several apps whose slug we already
 * knew exactly. Returns null rather than throwing when Composio doesn't have it — a missing logo
 * must never be an error.
 */
export async function getComposioToolkit(params: {
  apiKey: string;
  slug: string;
}): Promise<ComposioToolkit | null> {
  const raw = await readToolkit(params.apiKey, params.slug);
  if (!raw) return null;
  const slug = pick(raw, "slug", "key", "name_slug") || params.slug;
  const meta = (raw["meta"] as Record<string, unknown> | undefined) ?? raw;
  const description = pick(meta, "description", "short_description");
  const logo = pick(meta, "logo", "logo_url", "logoUrl", "icon");
  return {
    slug,
    name: pick(raw, "name") || slug,
    ...(description ? { description } : {}),
    ...(logo ? { logo } : {}),
    categories: strArray(meta["categories"] ?? raw["categories"]),
  };
}

/**
 * Get (creating if needed) an Auth Config for a toolkit using COMPOSIO'S OWN registered OAuth
 * app credentials, so connecting an app needs no dashboard work from us first. This is what makes
 * the whole directory connectable rather than browsable.
 *
 * Idempotent by caching the resulting `ac_…` id in KV, keyed by toolkit — creating a second one
 * for the same toolkit would work but would quietly accumulate config objects in the Composio
 * account, and the two would drift once one of them was edited by hand.
 *
 * Throws (rather than returning a placeholder) when Composio has no managed app for the toolkit —
 * a real, specific failure the caller surfaces to the user, not a Connect button that dead-ends.
 */
async function readToolkit(apiKey: string, slug: string): Promise<Record<string, unknown> | null> {
  const resp = await fetch(`${COMPOSIO_API_BASE}/toolkits/${encodeURIComponent(slug)}`, {
    headers: { "x-api-key": apiKey }, signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) return null;
  return readBoundedResponseJson<Record<string, unknown>>(resp, MAX_LINK_RESPONSE_BYTES).catch(() => null);
}

/** The key-style sign-in a toolkit offers, if any: one a person can complete with a secret of their own. */
async function keyAuthScheme(apiKey: string, slug: string): Promise<string | null> {
  const raw = await readToolkit(apiKey, slug);
  const details = Array.isArray(raw?.["auth_config_details"]) ? raw["auth_config_details"] as Array<Record<string, unknown>> : [];
  const offered = [...details.map((detail) => pick(detail, "mode", "auth_scheme")), ...strArray(raw?.["auth_schemes"])];
  return ["API_KEY", "BEARER_TOKEN", "BASIC"].find((scheme) => offered.includes(scheme)) ?? null;
}

export async function ensureComposioAuthConfig(params: {
  apiKey: string;
  toolkitSlug: string;
  cache?: KVNamespace | undefined;
}): Promise<string> {
  const cacheKey = `composio-auth-config:${params.toolkitSlug.toLowerCase()}`;
  if (params.cache) {
    const cached = await params.cache.get(cacheKey);
    if (cached) return cached;
  }

  const create = async (auth: Record<string, unknown>) => {
    const resp = await fetch(`${COMPOSIO_API_V31}/auth_configs`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": params.apiKey },
      body: JSON.stringify({ toolkit: { slug: params.toolkitSlug }, auth_config: { ...auth, name: `naelao-${params.toolkitSlug}` } }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = await readBoundedResponseJson<Record<string, unknown>>(resp, MAX_LINK_RESPONSE_BYTES).catch(() => ({} as Record<string, unknown>));
    const err = (json["error"] as Record<string, unknown> | undefined) ?? json;
    return { resp, json, message: resp.ok ? "" : pick(err, "message", "error") || `Composio auth-config creation failed: ${resp.status}` };
  };
  let made = await create({ type: "use_composio_managed_auth" });
  if (!made.resp.ok && /managed credentials|default auth config not found/i.test(made.message)) {
    // No ready-made sign-in. An app that takes the person's own key still connects: Composio's hosted page
    // asks them for it, so the key never passes through Naelao.
    const scheme = await keyAuthScheme(params.apiKey, params.toolkitSlug);
    if (!scheme) throw new Error("This app needs its own sign-in app before it can connect. Add it under \"Custom OAuth app\".");
    made = await create({ type: "use_custom_auth", authScheme: scheme, credentials: {} });
  }
  const { resp, json } = made;
  if (!resp.ok) throw new Error(made.message);
  const authConfig = (json["auth_config"] as Record<string, unknown> | undefined) ?? (json["data"] as Record<string, unknown> | undefined) ?? json;
  const id = pick(authConfig, "id", "auth_config_id", "authConfigId");
  if (!id) {
    throw new Error(`Composio did not return an auth config id for ${params.toolkitSlug}`);
  }
  // Cached without an expiry: an auth config is a durable object in the Composio account, and a
  // stale-but-valid id is exactly what we want on a later connect.
  if (params.cache) await params.cache.put(cacheKey, id);
  return id;
}
