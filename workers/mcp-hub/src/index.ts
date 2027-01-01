// G-I17: MCP Tool Server Registry — registers MCP servers per Space and proxies tool calls
import { errorLabel } from "@naelao/http";
import { disclosureForTools } from "./tool-search.js";
import { Hono } from "hono";
import { errorResponse, requestId, requireInternalHmac, mintInternalToken, readBoundedRequestText, readBoundedResponseJson, RequestBodyTooLargeError, signInternalRequest, resignForwardedRequest, upgradeInternalRequest, upgradeInternalInit } from "@naelao/http";
import { checkSsrf, isSpaceNetworkEgressDenied, scanAndScrubEgress } from "@naelao/security";
import { missingToolScopes } from "./connector-policy";
import type { ConnectorScope } from "./connector-policy";
import { checkConnectionOwner, connectionUsable, PRIVATE_USER_HEADER, spaceMembers } from "./connection-owner-gate.js";
import { composioListTools, composioToolCall, createHostedOAuthLink, executeComposioAction, personalComposioUserId, spaceComposioUserId } from "./composio";
import { pipedreamConnected, pipedreamListTools, pipedreamToolCall } from "./pipedream";
import { authorizeUserPortConnectorTool } from "./agentport-connector-gate.js";
import { revokeUserPortAliasBinding } from "./userport-revocation.js";
import { APP_GRANT_APPROVED_HEADER, APP_GRANT_KIND_HEADER, checkBotAppGrant, readActionKind } from "./bot-app-grant-gate.js";
import { callMcpTool, listAllMcpTools, McpProtocolError } from "./mcp-client.js";
import { durableMcpSessionHandle, mcpSessionKey, type McpSessionHandle } from "./mcp-session-store.js";
import { resolveServerToolGrant } from "./tool-scope-resolver.js";
import { traced, traceHandlers, currentTraceId } from "../../../packages/tracing/src/index.js";
export { McpSessionDO } from "./mcp-session-store.js";

export interface Env {
  ENVIRONMENT: string;
  PLATFORM_SECRET: string;
  PLATFORM_DB: D1Database;
  /** Credentials worker — resolves auth_secret_name → plaintext at call time (never stored here). */
  CREDENTIALS_WORKER?: Fetcher;
  /** D11.8.5: per server-and-user MCP session ids. Optional until the binding is deployed. */
  MCP_SESSIONS?: DurableObjectNamespace;
  /** Spec G-BF02 (universal-tools doctrine): PLATFORM-PROVIDED provider keys. Naelao holds ONE
   *  Composio key as a Workers Secret so provider-backed connectors work with zero
   *  builder configuration (the Claude/ChatGPT bundled-connector model) — never the BYO
   *  space-credential path, which stays reserved for a builder's OWN provider project. The key
   *  never leaves this worker. Optional: when unset and a connector has no BYO credential, calls
   *  degrade honestly with `provider_not_configured`. */
  COMPOSIO_API_KEY?: string;
  /** Pipedream client credentials are platform-owned and exchanged server-side for short-lived
   * access tokens. The secret and access token never enter the connector registry. */
  PIPEDREAM_CLIENT_ID?: string;
  PIPEDREAM_CLIENT_SECRET?: string;
  PIPEDREAM_PROJECT_ID?: string;
  PIPEDREAM_ENVIRONMENT?: string;
  /** OAuth2 connectors ("Connect with Whop" etc.): buildAuthHeaders proactively refreshes a
   *  near-expiry access token by calling this internal endpoint — only the agents worker holds
   *  the connector's OAuth client secret, so refresh logic lives there, not here. */
  AGENTS_WORKER?: Fetcher;
  /** Meters a call that rode on Naelao's OWN platform provider key (not the builder's BYO
   *  credential) so it bills the builder's org rather than being an open, unattributed platform
   *  cost sink. Optional/best-effort — degrades to unmetered (not unblocked) when unwired. */
  BILLING_WORKER?: Fetcher;
  /** AgentPort authorization receipts for explicitly synchronized UserPort connector aliases. */
  AGENTPORT_WORKER?: Fetcher;
}

/** Built-in connector shims are reachable through MCP Hub only. User-owned MCP servers never
 * receive this inter-worker proof. */
/** D14-07: signs calls to Naelao's own connector workers per request; other servers get the request as is. */
const signedBoundaryFetch = (secret: string) => async (url: string, init?: RequestInit): Promise<Response> =>
  globalThis.fetch(url, await upgradeInternalInit(url, init ?? {}, secret));

async function addManagedConnectorBoundaryHeaders(
  headers: Record<string, string>,
  serverUrl: string,
  env: Env,
  tenantId: string,
  spaceId: string,
): Promise<void> {
  const url = new URL(serverUrl);
  if (url.hostname !== "mcp.naelao.com" || !/^\/connectors\/gumroad\/?$/.test(url.pathname)) return;
  headers["x-naelao-tenant-id"] = tenantId;
  headers["x-naelao-space-id"] = spaceId;
  headers["x-naelao-internal-token"] = await mintInternalToken(env.PLATFORM_SECRET, tenantId);
}

/** D11.M3.3: a call on Naelao's own provider key is reserved synchronously, before the upstream request.
 *  The usage event goes to the generic POST /billing/usage sink. If the sink is missing, throws or refuses,
 *  the call is refused with metering_unavailable (fail closed), so no platform-key call goes unmetered. A
 *  builder's own BYO credential is never metered here. */
export type PlatformKeyReservation = { ok: true } | { ok: false; status: 503; errorCode: "metering_unavailable" };
export async function reservePlatformKeyUsage(env: Env, tenantId: string, spaceId: string, connectorProvider: string): Promise<PlatformKeyReservation> {
  const unavailable: PlatformKeyReservation = { ok: false, status: 503, errorCode: "metering_unavailable" };
  if (!env.BILLING_WORKER) return unavailable;
  try {
    const response = await traced(env.BILLING_WORKER).fetch(
      await signInternalRequest(new Request("http://billing-worker/billing/usage", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-naelao-tenant-id": tenantId,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
        },
        body: JSON.stringify({ schema_version: 2, space_id: spaceId, event_type: "platform_connector_key", quantity: 1,
          unit: "invocations", connector_provider: connectorProvider, payer_kind: "unknown", decision: "allowed",
          idempotency_key: `platform-connector-key:${crypto.randomUUID()}` }),
      }), env.PLATFORM_SECRET)
    );
    await response.body?.cancel().catch(() => undefined);
    return response.ok ? { ok: true } : unavailable;
  } catch {
    return unavailable;
  }
}

/**
 * Short-lived per-request HMAC credential token (mirrors workers/credentials generateCredentialToken).
 * Format: "t=<unix>,aid=<agentId>,v1=<hmac-hex>"; HMAC payload "<spaceId>:<agentId>:<timestamp>".
 * The credentials worker verifies signature + spaceId + 60s freshness before returning plaintext.
 */
export async function generateCredentialToken(platformSecret: string, tenantId: string, spaceId: string, agentId: string, actorId?: string, projectId?: string): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000);
  if (![tenantId, spaceId, agentId, ...(actorId ? [actorId] : []), ...(projectId ? [projectId] : [])].every((value) => /^[A-Za-z0-9._:-]{1,160}$/.test(value))) throw new Error("invalid_credential_token_scope");
  const runId = actorId ? crypto.randomUUID() : "";
  const traceId = actorId ? currentTraceId() : "";
  const spanId = actorId ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : "";
  // Same layout as workers/credentials generateCredentialToken: the project id sits between agent and actor.
  const pid = projectId ?? "";
  const signingInput = actorId
    ? `${tenantId}:${spaceId}:${agentId}:${pid}:${actorId}:${runId}::${traceId}:${spanId}:${timestamp}`
    : `${tenantId}:${spaceId}:${agentId}:${pid}:${timestamp}`;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(platformSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const pidPart = pid ? `,pid=${pid}` : "";
  return actorId
    ? `t=${timestamp},aid=${agentId},tid=${tenantId}${pidPart},uid=${actorId},rid=${runId},tr=${traceId},sp=${spanId},v4=${hex}`
    : `t=${timestamp},aid=${agentId},tid=${tenantId}${pidPart},v3=${hex}`;
}

type ConnectorProvider = "direct" | "composio" | "pipedream";
const MAX_TOOL_CALL_REQUEST_BYTES = 1024 * 1024;

async function revokeUserPortConnectorBindings(env: Env, tenantId: string, spaceId: string, serverId: string) {
  const pendingSync=await env.PLATFORM_DB.prepare(`SELECT operation_id FROM managed_service_operations
    WHERE tenant_id=? AND space_id=? AND operation_name='agentport_connector_sync'
      AND status IN ('pending','running','uncertain','held') AND json_extract(request_json,'$.serverId')=? LIMIT 1`)
    .bind(tenantId,spaceId,serverId).first<{operation_id:string}>();
  if (pendingSync) throw new Error("userport_agentport_sync_pending");
  const rows = await env.PLATFORM_DB.prepare(`SELECT alias_id FROM agentport_userport_connector_bindings
    WHERE tenant_id=? AND space_id=? AND server_id=? AND (status IN ('active','pending','sync_required')
      OR (status='revoked' AND previous_account_id IS NOT NULL))`)
    .bind(tenantId, spaceId, serverId).all<{alias_id:string}>();
  for (const row of rows.results ?? []) await revokeUserPortAliasBinding(env, tenantId, spaceId, row.alias_id);
}

async function parseBoundedJson<T>(request: Request, maximumBytes: number): Promise<
  | { ok: true; value: T }
  | { ok: false; status: 400 | 413; errorCode: "invalid_request" | "request_body_too_large" }
> {
  let text: string;
  try {
    text = await readBoundedRequestText(request, maximumBytes);
  } catch (error) {
    return error instanceof RequestBodyTooLargeError
      ? { ok: false, status: 413, errorCode: "request_body_too_large" }
      : { ok: false, status: 400, errorCode: "invalid_request" };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { ok: false, status: 400, errorCode: "invalid_request" };
    return { ok: true, value: parsed as T };
  } catch {
    return { ok: false, status: 400, errorCode: "invalid_request" };
  }
}

export interface McpServer {
  id: string;
  space_id: string;
  tenant_id: string;
  name: string;
  url: string;
  auth_type: "bearer" | "api_key" | "none" | "oauth2";
  auth_secret_name: string | null; // references space_credentials table
  enabled: number; // 0 or 1 (D1 stores booleans as integers)
  connector_provider: ConnectorProvider;
  /** Provider's opaque connection reference. For Pipedream this is the external user id; never an OAuth token. */
  provider_connection_id: string | null;
  /** Who connected a sign-in account, and whether they shared it with the Space. */
  connected_by?: string | null;
  shared?: number;
  created_at: string;
  updated_at: string;
}

// ── Phase P: Composio provider routing ────────────────────────────────────────────
// When connector_provider is 'composio', we route the tool call through the
// provider's execute-action API instead of calling the server URL directly. The script-native
// "6 ops only" surface is unchanged — more connector inventory, same surface.
// Both providers need an API key stored as a space-level credential; the connection_id stored in
// provider_connection_id scopes the call to the correct end-user OAuth connection on the provider side.

function validateEnv(env: Env): void {
  if (!env.PLATFORM_SECRET) throw new Error("Missing required secret: PLATFORM_SECRET");
}

async function hasActiveTenantSpace(db: D1Database, tenantId: string, spaceId: string): Promise<boolean> {
  const space = await db.prepare(
    "SELECT 1 AS active FROM spaces WHERE id = ? AND tenant_id = ? AND status = 'active' LIMIT 1"
  ).bind(spaceId, tenantId).first();
  return space !== null;
}

const app = new Hono<{ Bindings: Env }>();
app.use("*", requestId);
app.use("*", async (c, next) => {
  validateEnv(c.env);
  await next();
});
// §A1.17 Phase I: this worker's only real ingress is direct service bindings from the agents
// worker (mcp-connector's ctx.env.mcpHubWorker, and now the ctx.mcp isolate loopback) — never
// the public router — so `workers_dev = false` is the primary control. This adds the same
// defense-in-depth `requireInternalHmac` backstop every other internal-only worker in the
// platform already has (credentials, billing's /internal/*, spaces' /internal/*) in case that
// ever slips.
app.use("/v1/spaces/*", requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET));
app.use("/connectors/composio/*", requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET));

app.post("/connectors/composio/connect", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.header("x-naelao-space-id") ?? "";
  if (!spaceId) return c.json({ error_code: "bad_request", message: "Missing space" }, 400);
  if (!await hasActiveTenantSpace(c.env.PLATFORM_DB, tenantId, spaceId)) {
    return c.json({ error_code: "space_not_found", message: "Active space not found for tenant" }, 404);
  }
  if (await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, spaceId)) return c.json({ error_code: "air_gap_egress_denied", message: "This space does not permit network connectors" }, 403);
  const parsedBody = await parseBoundedJson<{ auth_config_id?: string; scope?: string; callback_url?: string }>(c.req.raw, 64 * 1024);
  if (!parsedBody.ok) return c.json({ error_code: parsedBody.errorCode }, parsedBody.status);
  const body = parsedBody.value;
  if (!body.auth_config_id || !body.callback_url) return c.json({ error_code: "bad_request", message: "auth_config_id and callback_url are required" }, 400);
  // D11.M3.1: the connected-account owner is derived here. A client-supplied user_id is ignored, so one member
  // cannot attach their account to another member's connection.
  const callerUserId = c.req.header("x-naelao-user-id") ?? "";
  const scope = body.scope === "business" ? "business" : "personal";
  let connectedUserId: string;
  try {
    connectedUserId = scope === "business" ? spaceComposioUserId(spaceId) : personalComposioUserId(spaceId, callerUserId);
  } catch {
    return c.json({ error_code: "bad_request", message: "A personal connection needs the signed-in member" }, 400);
  }
  try {
    return c.json(await createHostedOAuthLink(c.env, { authConfigId: body.auth_config_id, userId: connectedUserId, callbackUrl: body.callback_url }));
  } catch (error) {
    return c.json({ error_code: "composio_error", message: (error as Error).message }, 502);
  }
});

// P24.09c: what a shared Project's connected account can do. Internal only; the caller has checked the Project.
app.get("/connectors/composio/tools", async (c) => {
  const connectionId = c.req.query("connection_id") ?? "";
  if (!c.req.header("x-naelao-tenant-id") || !connectionId) return c.json({ error_code: "bad_request" }, 400);
  if (!c.env.COMPOSIO_API_KEY) return c.json({ error_code: "provider_not_configured" }, 503);
  return c.json(await composioListTools(connectionId, c.env.COMPOSIO_API_KEY));
});

app.post("/connectors/composio/execute", async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.header("x-naelao-space-id") ?? "";
  if (!spaceId) return c.json({ error_code: "bad_request", message: "Missing space" }, 400);
  if (!await hasActiveTenantSpace(c.env.PLATFORM_DB, tenantId, spaceId)) {
    return c.json({ error_code: "space_not_found", message: "Active space not found for tenant" }, 404);
  }
  if (await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, spaceId)) return c.json({ error_code: "air_gap_egress_denied", message: "This space does not permit network connectors" }, 403);
  const parsedBody = await parseBoundedJson<{ connection_id?: string; action?: string; arguments?: Record<string, unknown> }>(c.req.raw, MAX_TOOL_CALL_REQUEST_BYTES);
  if (!parsedBody.ok) return c.json({ error_code: parsedBody.errorCode }, parsedBody.status);
  const body = parsedBody.value;
  if (!body.connection_id || !body.action) return c.json({ error_code: "bad_request", message: "connection_id and action are required" }, 400);
  const dlp = scanAndScrubEgress(body.arguments ?? {});
  if (dlp.findings.length) return c.json({ error_code: "egress_dlp_blocked", message: "Connector payload contains protected data" }, 422);
  try {
    // D11.M3.3: this route always uses Naelao's platform key, so the usage is reserved before the call.
    const reservation = await reservePlatformKeyUsage(c.env, tenantId, spaceId, "composio");
    if (!reservation.ok) return c.json({ error_code: reservation.errorCode, message: "Platform connector usage could not be recorded; the call was not made." }, reservation.status);
    const data = await executeComposioAction(c.env, { connectionId: body.connection_id, action: body.action, ...(body.arguments ? { arguments: body.arguments } : {}) });
    return c.json({ result: data });
  } catch (error) {
    return c.json({ error_code: "upstream_error", message: (error as Error).message }, 502);
  }
});

function getCallerIdentity(c: { req: { header: (h: string) => string | undefined } }): {
  tenantId: string;
  userId: string;
} {
  return {
    tenantId: c.req.header("x-naelao-tenant-id") ?? "",
    userId: c.req.header("x-naelao-user-id") ?? "",
  };
}

// S0.5: was a literal-only hostname/IP blocklist (no DNS resolution, so a DNS-rebinding attack —
// register a public-IP hostname, then repoint its DNS to an internal address — sailed straight
// through) checked ONLY at registration time, never again before the actual outbound fetch. Now
// backed by the shared @naelao/security checkSsrf (DoH resolution, the same guard
// workers/browser/src/index.ts uses), and called again immediately before every outbound MCP
// fetch below — not just at registration — so a hostname that resolves safely at registration
// but is repointed afterward is still caught at call time.
async function validateMcpUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; message: string }> {
  const result = await checkSsrf(rawUrl);
  if (result.blocked) {
    return { ok: false, message: result.reason ?? "url failed SSRF validation" };
  }
  return { ok: true, url: new URL(rawUrl) };
}

/**
 * Resolve a credential reference (auth_secret_name → encrypted vault → plaintext) through the
 * credentials worker, then build the auth headers for the upstream MCP server. The plaintext is
 * fetched per call and never persisted in mcp_servers — the row only holds the credential NAME.
 * agentId scopes the short-lived credential token (for the vault's audit trail).
 *
 * §A1.18 connector scope model: `actingUserId`, when given, is passed to the credentials worker
 * as `on_behalf_of_user_id` — the plaintext-resolution route already implements the full
 * space-override > user > space-shared hierarchy (`resolveCredential`, unchanged by this pass),
 * it just never received an acting user from any caller. This is what makes a `scope='user'`
 * connector credential (a member's own personal account) actually reachable at call time — before
 * this, every resolution here was effectively space-only regardless of what was stored. Absent
 * (the vast majority of calls — most connectors are space-scoped) resolves exactly as before.
 */
/** Normalizes the `x-naelao-connector-scope` header (set by the mcp-connector prebuilt from the
 *  chat surface's per-session connector-mode preference) into buildAuthHeaders' preferScope
 *  param — any other/absent value degrades to undefined (today's default resolution), never a
 *  thrown error over a malformed header. */
function readPreferScope(raw: string | undefined): "business" | "personal" | undefined {
  return raw === "business" || raw === "personal" ? raw : undefined;
}

export async function buildAuthHeaders(
  server: McpServer,
  env: Env,
  agentId: string,
  actingUserId?: string,
  /** §A1 connector default-vs-personal switch: forwarded verbatim to the credentials worker's
   *  resolveCredential (see that function's own doc for the tier semantics). Absent for every
   *  pre-existing caller — byte-identical behavior. */
  preferScope?: "business" | "personal",
  /** D11.8.8: the signed project scope. A project-bound credential resolves only when this is set. */
  projectId?: string
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (server.auth_type === "none" || !server.auth_secret_name) return headers;

  if (!env.CREDENTIALS_WORKER) {
    throw new Error("Credential resolution requires CREDENTIALS_WORKER binding");
  }
  const token = await generateCredentialToken(env.PLATFORM_SECRET, server.tenant_id, server.space_id, agentId, actingUserId, projectId || undefined);
  const resp = await traced(env.CREDENTIALS_WORKER).fetch(
    await upgradeInternalRequest(new Request(
      `http://credentials/v1/internal/spaces/${server.space_id}/credentials/${encodeURIComponent(server.auth_secret_name)}/plaintext`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-naelao-tenant-id": server.tenant_id,
          "x-naelao-credential-token": token,
        },
        body: JSON.stringify({
          ...(actingUserId ? { on_behalf_of_user_id: actingUserId } : {}),
          ...(preferScope ? { prefer_scope: preferScope } : {}),
          // D11.8.3: the credential may only leave for the destination its server was registered with.
          ...(server.url ? { target_url: server.url } : {}),
        }),
      }
    ), env.PLATFORM_SECRET)
  );
  if (resp.status === 404) {
    const body = await readBoundedResponseJson<{ error_code?: string }>(resp, 8 * 1024).catch(() => ({} as { error_code?: string }));
    if (body.error_code === "personal_credential_required") {
      throw new Error(`personal_credential_required: no personal account connected for '${server.name}' — switch to the business account or connect your own`);
    }
  }
  if (!resp.ok) {
    throw new Error(`Failed to resolve credential '${server.auth_secret_name}' (${resp.status})`);
  }
  const { value } = await readBoundedResponseJson<{ value: string }>(resp, 16 * 1024);
  if (server.auth_type === "bearer") headers["Authorization"] = `Bearer ${value}`;
  else if (server.auth_type === "api_key") headers["X-API-Key"] = value;
  else if (server.auth_type === "oauth2") {
    headers["Authorization"] = `Bearer ${await resolveOAuthAccessToken(server, env, value)}`;
  }
  return headers;
}

interface OAuthCredentialValue {
  access_token: string;
  refresh_token: string;
  /** Epoch millis. */
  expires_at: number;
}

// Refresh a bit before actual expiry so a call in flight doesn't race token expiration.
const OAUTH_REFRESH_BUFFER_MS = 5 * 60_000;

/** Resolves an oauth2 connector's access token, proactively refreshing via the agents worker
 *  (the only place that holds the connector's OAuth client secret) when near expiry. Never
 *  throws on a refresh failure — falls back to the current (possibly stale) access token so a
 *  transient refresh-endpoint outage doesn't turn every call into a hard failure; the upstream
 *  connector call itself will surface a real 401 if the token has actually expired. */
export async function resolveOAuthAccessToken(server: McpServer, env: Env, rawValue: string): Promise<string> {
  let tokens: OAuthCredentialValue;
  try {
    tokens = JSON.parse(rawValue) as OAuthCredentialValue;
  } catch {
    // Not a JSON blob — treat as a bare access token (defensive; shouldn't happen for a
    // correctly-registered oauth2 server).
    return rawValue;
  }
  if (!tokens.expires_at || Date.now() < tokens.expires_at - OAUTH_REFRESH_BUFFER_MS) {
    return tokens.access_token;
  }
  // D11.M4.2: an expired token is never used after a failed refresh. Concurrent callers share one
  // in-flight refresh per connection (per isolate); a failure surfaces as reauth_required.
  const flightKey = `${server.id}:${tokens.refresh_token}`;
  const inFlight = refreshInFlight.get(flightKey);
  if (inFlight) return inFlight;
  const flight = refreshOAuthAccessToken(server, env, tokens).finally(() => refreshInFlight.delete(flightKey));
  refreshInFlight.set(flightKey, flight);
  return flight;
}

const refreshInFlight = new Map<string, Promise<string>>();

async function refreshOAuthAccessToken(server: McpServer, env: Env, tokens: OAuthCredentialValue): Promise<string> {
  const reauth = (reason: string) => new Error(`reauth_required: ${reason}`);
  if (!env.AGENTS_WORKER) throw reauth("no refresh path is configured for this connection");
  let resp: Response;
  try {
    const token = await mintInternalToken(env.PLATFORM_SECRET, server.tenant_id);
    resp = await traced(env.AGENTS_WORKER).fetch(
      await signInternalRequest(new Request("http://agents-worker/internal/connectors/oauth/refresh", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": server.tenant_id, "x-naelao-internal-token": token },
        body: JSON.stringify({ space_id: server.space_id, platform: server.name, refresh_token: tokens.refresh_token }),
      }), env.PLATFORM_SECRET)
    );
  } catch {
    throw reauth("the token refresh could not be reached");
  }
  if (!resp.ok) throw reauth(`the token refresh was refused (${resp.status})`);
  const refreshed = await readBoundedResponseJson<{ access_token?: string }>(resp, 16 * 1024).catch(() => ({} as { access_token?: string }));
  if (!refreshed.access_token) throw reauth("the token refresh returned no access token");
  return refreshed.access_token;
}

type ProviderKeyResolution =
  | { ok: true; apiKey: string; source: "byo" | "platform" }
  | { ok: false; status: 400 | 502 | 503; errorCode: string; message: string };

/**
 * G-BF02: resolve the provider API key for a Composio-routed connector.
 *
 * Order matters: BYO wins when the row names a vault credential — a builder running their own
 * provider project keeps full control (and their own provider billing). Only when NO credential
 * is named does the PLATFORM key apply: Naelao's own Composio key, injected
 * server-side, never visible to (or enterable by) any builder or end user. Neither configured
 * → an honest, explicit error — never a silent empty result.
 */
async function resolveProviderApiKey(server: McpServer, env: Env, agentId: string): Promise<ProviderKeyResolution> {
  if (server.auth_secret_name) {
    let authHeaders: Record<string, string>;
    try {
      authHeaders = await buildAuthHeaders(server, env, agentId);
    } catch (err) {
      return { ok: false, status: 502, errorCode: "credential_error", message: (err as Error).message };
    }
    const apiKey = authHeaders["Authorization"]?.replace("Bearer ", "") ?? authHeaders["X-API-Key"] ?? "";
    if (!apiKey) {
      // Declared BYO but resolved to nothing (e.g. auth_type 'none' with a secret name) — a
      // registration bug. Deliberately NOT falling back to the platform key: that would silently
      // mask the misconfiguration and bill Naelao's provider account for a builder-project
      // connector.
      return {
        ok: false, status: 400, errorCode: "credential_error",
        message: `Credential '${server.auth_secret_name}' resolved to no API key (check the connector's auth_type)`,
      };
    }
    return { ok: true, apiKey, source: "byo" };
  }

  if (server.connector_provider === "composio" && env.COMPOSIO_API_KEY) {
    return { ok: true, apiKey: env.COMPOSIO_API_KEY, source: "platform" };
  }
  return {
    ok: false, status: 503, errorCode: "provider_not_configured",
    message: `${server.connector_provider} connectors are not configured on this platform (no platform credentials set) and this connector has no credential of its own`,
  };
}

// GET /v1/spaces/:spaceId/mcp-servers — list registered MCP servers
app.get("/v1/spaces/:spaceId/mcp-servers", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");

  const { results } = await c.env.PLATFORM_DB.prepare(
    "SELECT id, name, url, auth_type, enabled, connector_provider, provider_connection_id, connected_by, shared, app, label, created_at FROM mcp_servers WHERE space_id = ? AND tenant_id = ?"
  )
    .bind(spaceId, tenantId)
    .all<{ connector_provider: string; auth_type: string; connected_by: string | null; shared: number }>();

  // A bot's run is told which accounts it may use; the call itself is checked again.
  if (!c.req.header("x-naelao-agent-id")) return c.json({ data: results });
  const members = await spaceMembers(c.env.PLATFORM_DB, spaceId, tenantId).catch(() => null);
  const privateUserId = c.req.header(PRIVATE_USER_HEADER) ?? "";
  return c.json({ data: (results ?? []).map((row) => ({ ...row, usable: members !== null && connectionUsable(row, privateUserId, members) })) });
});

// POST /v1/spaces/:spaceId/mcp-servers — register a new MCP server
app.post("/v1/spaces/:spaceId/mcp-servers", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");

  const parsedBody = await parseBoundedJson<{
    name: string;
    url?: string;
    auth_type?: "bearer" | "api_key" | "none";
    auth_secret_name?: string;
    connector_provider?: ConnectorProvider;
    provider_connection_id?: string;
    app?: string;
  }>(c.req.raw, 64 * 1024);
  if (!parsedBody.ok) return c.json({ error_code: parsedBody.errorCode }, parsedBody.status);
  const body = parsedBody.value;

  // D11.M1.1: a person registers only as the owner or an admin of the Space. The role header is set
  // by the spaces worker for business members; a builder's own call carries none. A bot's own
  // registration waits for a person's approval before it gets here (`mcp.register` always asks).
  const role = c.req.header("x-naelao-space-role");
  if (role && role !== "owner" && role !== "admin") {
    return c.json({ error_code: "forbidden", message: "Only an owner or admin can register a server" }, 403);
  }

  // E-1 (D11.8.2): an agent-initiated request (the agent bridge always sends x-naelao-agent-id)
  // must never bind a stored credential to a server URL; buildAuthHeaders would send the bearer to
  // whatever host the agent named. Owner-initiated registration keeps working until the
  // per-credential allowed_hosts binding (D11.8.3) and the pending-approval state exist.
  if (body.auth_secret_name && c.req.header("x-naelao-agent-id")) {
    return c.json({ error_code: "credential_registration_requires_owner", message: "Agents cannot register a server that uses a stored credential; ask the owner to connect it" }, 403);
  }

  const connectorProvider: ConnectorProvider = body.connector_provider ?? "direct";
  if (!["direct", "composio", "pipedream"].includes(connectorProvider)) {
    return c.json({ error_code: "bad_request", message: "connector_provider must be 'direct', 'composio', or 'pipedream'" }, 400);
  }

  // For provider-routed connectors a url is optional (the provider resolves the endpoint);
  // for direct connections a url is required.
  const url = body.url ?? "";
  if (connectorProvider === "direct" && !body.name) {
    return c.json({ error_code: "bad_request", message: "name is required" }, 400);
  }
  if (connectorProvider === "direct" && !url) {
    return c.json({ error_code: "bad_request", message: "url is required for direct connectors" }, 400);
  }
  if (!body.name) {
    return c.json({ error_code: "bad_request", message: "name is required" }, 400);
  }

  // SSRF checks apply only to direct connectors (the provider handles routing for Composio).
  if (connectorProvider === "direct") {
    const urlValidation = await validateMcpUrl(url);
    if (!urlValidation.ok) {
      return c.json({ error_code: "bad_request", message: urlValidation.message }, 400);
    }
  }

  if (connectorProvider !== "direct" && !body.provider_connection_id) {
    return c.json({ error_code: "bad_request", message: `provider_connection_id is required for ${connectorProvider} connectors` }, 400);
  }

  // The provider is an immutable workspace-level pin for a given app. Explicitly reconnecting
  // with the same provider is allowed; switching provider requires removing the old connector.
  const pinned = await c.env.PLATFORM_DB.prepare(
    "SELECT connector_provider FROM mcp_servers WHERE space_id = ? AND tenant_id = ? AND name = ? LIMIT 1"
  ).bind(spaceId, tenantId, body.name).first<{ connector_provider: ConnectorProvider }>();
  if (pinned) {
    if (pinned.connector_provider !== connectorProvider) {
      return c.json({ error_code: "connector_provider_pinned", message: `This workspace already pins ${body.name} to ${pinned.connector_provider}; remove it before changing providers` }, 409);
    }
    return c.json({ error_code: "connector_already_registered", message: `${body.name} is already registered in this workspace` }, 409);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const authType = body.auth_type ?? "none";
  const authSecretName = body.auth_secret_name ?? null;
  const providerConnectionId = body.provider_connection_id ?? null;

  await c.env.PLATFORM_DB.prepare(
    `INSERT INTO mcp_servers (id, space_id, tenant_id, name, url, auth_type, auth_secret_name, enabled, connector_provider, provider_connection_id, created_at, updated_at, app)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
  )
    .bind(id, spaceId, tenantId, body.name, url, authType, authSecretName, connectorProvider, providerConnectionId, now, now, typeof body.app === "string" && body.app !== body.name ? body.app : null)
    .run();

  return c.json(
    { id, name: body.name, url, auth_type: authType, connector_provider: connectorProvider, enabled: true, created_at: now },
    201
  );
});

// PATCH /v1/spaces/:spaceId/mcp-servers/:serverId — update enabled state
app.patch("/v1/spaces/:spaceId/mcp-servers/:serverId", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");
  const serverId = c.req.param("serverId");

  const parsedBody = await parseBoundedJson<{ enabled?: boolean; provider_connection_id?: string }>(c.req.raw, 16 * 1024);
  if (!parsedBody.ok) return c.json({ error_code: parsedBody.errorCode }, parsedBody.status);
  const body = parsedBody.value;
  if (typeof body.enabled !== "boolean") {
    return c.json({ error_code: "bad_request", message: "enabled (boolean) is required" }, 400);
  }

  const now = new Date().toISOString();
  if (!body.enabled) {
    try { await revokeUserPortConnectorBindings(c.env, tenantId, spaceId, serverId); }
    catch (error) {
      const cleanupPending=error instanceof Error&&error.message==="userport_agentport_sync_cleanup_pending";
      return c.json({ error_code: cleanupPending?error.message:"agentport_connector_revocation_pending" }, cleanupPending?409:503);
    }
  }
  // A reconnected account signs in under a new provider connection.
  const connection = typeof body.provider_connection_id === "string" && body.provider_connection_id ? body.provider_connection_id : null;
  const result = await c.env.PLATFORM_DB.prepare(
    "UPDATE mcp_servers SET enabled = ?, provider_connection_id = COALESCE(?, provider_connection_id), updated_at = ? WHERE id = ? AND space_id = ? AND tenant_id = ?"
  )
    .bind(body.enabled ? 1 : 0, connection, now, serverId, spaceId, tenantId)
    .run();

  if (result.meta.changes === 0) {
    return c.json({ error_code: "not_found", message: "MCP server not found" }, 404);
  }
  return c.json({ id: serverId, enabled: body.enabled, updated_at: now });
});

// DELETE /v1/spaces/:spaceId/mcp-servers/:serverId
app.delete("/v1/spaces/:spaceId/mcp-servers/:serverId", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");
  const serverId = c.req.param("serverId");

  try { await revokeUserPortConnectorBindings(c.env, tenantId, spaceId, serverId); }
  catch (error) {
    const cleanupPending=error instanceof Error&&error.message==="userport_agentport_sync_cleanup_pending";
    return c.json({ error_code: cleanupPending?error.message:"agentport_connector_revocation_pending" }, cleanupPending?409:503);
  }
  await c.env.PLATFORM_DB.prepare("DELETE FROM connector_aliases WHERE server_id=? AND space_id=? AND tenant_id=?")
    .bind(serverId, spaceId, tenantId).run();
  const result = await c.env.PLATFORM_DB.prepare(
    "DELETE FROM mcp_servers WHERE id = ? AND space_id = ? AND tenant_id = ?"
  )
    .bind(serverId, spaceId, tenantId)
    .run();

  if (result.meta.changes === 0) {
    return c.json({ error_code: "not_found", message: "MCP server not found" }, 404);
  }
  return c.json({ deleted: true });
});

// GET /v1/spaces/:spaceId/mcp-servers/:serverId/tools — list tools from an MCP server
app.get("/v1/spaces/:spaceId/mcp-servers/:serverId/tools", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");
  const serverId = c.req.param("serverId");
  if (await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, spaceId)) {
    return c.json({ error_code: "air_gap_egress_denied", message: "This space does not permit network connectors" }, 403);
  }

  const server = await c.env.PLATFORM_DB.prepare(
    "SELECT * FROM mcp_servers WHERE id = ? AND space_id = ? AND tenant_id = ? AND enabled = 1"
  )
    .bind(serverId, spaceId, tenantId)
    .first<McpServer>();

  if (!server) {
    return c.json({ error_code: "not_found", message: "MCP server not found or disabled" }, 404);
  }
  // Per-bot app permissions: a bot with no access to this app cannot discover its tools either.
  const listGrant = await checkBotAppGrant(c.env.PLATFORM_DB, {
    tenantId, spaceId, appKey: server.name, projectId: c.req.header("x-naelao-project-id") ?? "",
    userId: c.req.header("x-naelao-user-id") ?? "", operation: "list", kind: "read", approved: false,
  });
  if (!listGrant.ok) return c.json({ error_code: listGrant.errorCode, message: listGrant.message }, listGrant.status);
  const listOwner = await checkConnectionOwner(c.env.PLATFORM_DB, server, { spaceId, tenantId, privateUserId: c.req.header(PRIVATE_USER_HEADER) ?? "" });
  if (listOwner) return c.json({ error_code: listOwner.errorCode, message: listOwner.message }, listOwner.status);

  // Provider-routed connectors skip direct SSRF/credential checks and go through the provider API.
  // G-BF02: key resolution is BYO-credential-first, then Naelao's platform key — see
  // resolveProviderApiKey.
  if (server.connector_provider === "composio") {
    const keyRes = await resolveProviderApiKey(server, c.env, c.req.header("x-naelao-agent-id") ?? "mcp-hub");
    if (!keyRes.ok) {
      return c.json({ error_code: keyRes.errorCode, message: keyRes.message }, keyRes.status);
    }
    if (!server.provider_connection_id) {
      return c.json({ error_code: "bad_request", message: "Provider connection_id missing" }, 400);
    }
    try {
      return c.json(await composioListTools(server.provider_connection_id, keyRes.apiKey));
    } catch {
      return c.json({ error_code: "upstream_error", message: "Composio could not list actions for this app" }, 502);
    }
  }
  if (server.connector_provider === "pipedream") {
    if (!server.provider_connection_id) return c.json({ error_code: "bad_request", message: "Pipedream external user id missing" }, 400);
    try { return c.json(await pipedreamListTools(c.env, server.name)); }
    catch (error) {
      const message = (error as Error).message;
      if (message.includes("not configured")) return c.json({ error_code: "provider_not_configured", message: "Pipedream is not configured on this platform" }, 503);
      return c.json({ error_code: "provider_error", message: "Pipedream could not list actions for this app" }, 502);
    }
  }

  // S0.5: re-validate at CALL TIME, not just registration — a hostname that resolved to a
  // public IP when registered can be repointed via DNS afterward (rebinding) to an internal
  // address. Checked BEFORE resolving credentials, so a URL that now fails validation never
  // even causes a credential lookup, let alone gets the resolved credential attached to a fetch.
  const callTimeValidation = await validateMcpUrl(server.url);
  if (!callTimeValidation.ok) {
    return c.json({ error_code: "bad_request", message: `MCP server URL failed SSRF validation: ${callTimeValidation.message}` }, 400);
  }

  let headers: Record<string, string>;
  try {
    headers = await buildAuthHeaders(
      server, c.env, c.req.header("x-naelao-agent-id") ?? "mcp-hub", c.req.header("x-naelao-user-id") || undefined,
      readPreferScope(c.req.header("x-naelao-connector-scope")), c.req.header("x-naelao-project-id") || undefined
    );
  } catch (err) {
    const message = (err as Error).message;
    return c.json(message.startsWith("reauth_required") ? { error_code: "reauth_required", message: "This connection must be reconnected by its owner" } : { error_code: "credential_error", message }, 502);
  }
  await addManagedConnectorBoundaryHeaders(headers, server.url, c.env, tenantId, spaceId);

  // D11.M2.1/M2.2: initialize a Streamable HTTP session, follow tools/list cursors (bounded).
  try {
    const listed = await listAllMcpTools(server.url, headers, signedBoundaryFetch(c.env.PLATFORM_SECRET), sessionStoreFor(c.env, server.id, tenantId, spaceId, c.req.header("x-naelao-user-id") || null));
    // D11.8.14: above 30 tools, `?q=` returns only the best matches (disclosure "search"); otherwise the full list.
    // A tool without a string name is invalid MCP and is dropped. A missing description is optional in MCP and becomes "".
    const named = listed
      .filter((tool): tool is { name: string; description?: unknown } => typeof (tool as { name?: unknown })?.name === "string")
      .map((tool) => ({ ...tool, description: typeof tool.description === "string" ? tool.description : "" }));
    const disclosed = disclosureForTools(named, c.req.query("q"));
    return c.json({ tools: disclosed.tools, disclosure: disclosed.disclosure, total: disclosed.total, ...(disclosed.other_names ? { other_names: disclosed.other_names } : {}) });
  } catch (error) {
    if (error instanceof McpProtocolError && error.code === "tool_error") return c.json({ error_code: "tool_error", message: error.message }, 422);
    console.error("[mcp-hub] tools/list failed:", errorLabel(error));
    return c.json({ error_code: "upstream_error", message: error instanceof McpProtocolError ? error.message : "Failed to reach MCP server" }, 502);
  }
});

app.get("/v1/spaces/:spaceId/connector-aliases", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const { results } = await c.env.PLATFORM_DB.prepare(
    `SELECT a.id,a.alias,a.scope,a.project_id,a.user_id,a.server_id,a.granted_scopes_json,a.updated_at,
       b.status AS agentport_status,b.owner_link_id AS agentport_owner_link_id,l.status AS agentport_owner_link_status,
       b.tool_actions_json AS agentport_tool_actions_json
     FROM connector_aliases a LEFT JOIN agentport_userport_connector_bindings b
       ON b.tenant_id=a.tenant_id AND b.space_id=a.space_id AND b.alias_id=a.id
     LEFT JOIN managed_service_owner_links l ON l.id=b.owner_link_id AND l.tenant_id=b.tenant_id
     WHERE a.tenant_id=? AND a.space_id=? ORDER BY a.alias,a.scope`
  ).bind(tenantId, c.req.param("spaceId")).all();
  // D11.8.13: personal aliases (scope user) are visible only to the member they belong to.
  const callerUserId = c.req.header("x-naelao-user-id") ?? "";
  const visible = (results ?? []).filter((row) => row.scope !== "user" || (callerUserId !== "" && row.user_id === callerUserId));
  return c.json({ data: visible.map((row) => {
    let operations: string[] = [];
    try {
      const parsed = JSON.parse(String(row.agentport_tool_actions_json ?? "[]")) as unknown;
      if (Array.isArray(parsed)) operations = parsed.flatMap((entry) => entry && typeof entry === "object"
        && typeof (entry as Record<string, unknown>).toolName === "string" ? [(entry as Record<string, string>).toolName!] : []);
    } catch { /* malformed mapping is displayed as no selected operations; provider calls fail closed */ }
    return { ...row, agentport_operations: operations, agentport_tool_actions_json: undefined };
  }) });
});

app.post("/v1/spaces/:spaceId/connector-aliases", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");
  const parsedBody = await parseBoundedJson<{ alias: string; scope: ConnectorScope; project_id?: string; user_id?: string; server_id: string; granted_scopes?: string[] }>(c.req.raw, 64 * 1024);
  if (!parsedBody.ok) return c.json({ error_code: parsedBody.errorCode }, parsedBody.status);
  const body = parsedBody.value;
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(body.alias ?? "") || !["space_shared", "project_bound", "user_personal"].includes(body.scope)) {
    return c.json({ error_code: "bad_request", message: "Invalid alias or scope" }, 400);
  }
  // The durable schema intentionally uses compact storage values (space/project/user); map the
  // public authorization vocabulary at this boundary rather than writing values its CHECK rejects.
  const storedScope = body.scope === "space_shared" ? "space" : body.scope === "project_bound" ? "project" : "user";
  const callerUser = c.req.header("x-naelao-user-id") ?? "";
  const userId = body.scope === "user_personal" ? callerUser : null;
  const projectId = body.scope === "project_bound" ? body.project_id ?? null : null;
  if ((body.scope === "user_personal" && !userId) || (body.scope === "project_bound" && !projectId)) {
    return c.json({ error_code: "bad_request", message: "Requested scope identity is missing" }, 400);
  }
  const server = await c.env.PLATFORM_DB.prepare(
    "SELECT id FROM mcp_servers WHERE id=? AND tenant_id=? AND space_id=? AND enabled=1"
  ).bind(body.server_id, tenantId, spaceId).first();
  if (!server) return c.json({ error_code: "not_found", message: "Connector not found" }, 404);
  const scopes = [...new Set((body.granted_scopes ?? []).filter((s) => /^[a-z0-9:._-]{1,128}$/i.test(s)))];
  const existing = await c.env.PLATFORM_DB.prepare(
    `SELECT id,server_id FROM connector_aliases WHERE tenant_id=? AND space_id=? AND alias=? AND scope=?
      AND ifnull(project_id,'')=ifnull(?,'') AND ifnull(user_id,'')=ifnull(?,'')`
  ).bind(tenantId, spaceId, body.alias, storedScope, projectId, userId).first<{ id: string; server_id: string }>();
  const id = existing?.id ?? crypto.randomUUID();
  if (existing) {
    if (existing.server_id !== body.server_id) {
      try { await revokeUserPortAliasBinding(c.env, tenantId, spaceId, id); }
      catch { return c.json({ error_code: "agentport_connector_revocation_pending" }, 503); }
    }
    await c.env.PLATFORM_DB.prepare(
      `UPDATE connector_aliases SET server_id=?, granted_scopes_json=?, updated_at=datetime('now')
       WHERE id=? AND tenant_id=? AND space_id=?`
    ).bind(body.server_id, JSON.stringify(scopes), id, tenantId, spaceId).run();
  } else {
    await c.env.PLATFORM_DB.prepare(
    `INSERT INTO connector_aliases
       (id,tenant_id,space_id,alias,scope,project_id,user_id,server_id,granted_scopes_json)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).bind(id, tenantId, spaceId, body.alias, storedScope, projectId, userId, body.server_id, JSON.stringify(scopes)).run();
  }
  await c.env.PLATFORM_DB.prepare(
    `INSERT INTO connector_alias_audit (id,tenant_id,space_id,alias_id,alias,action,actor_id,project_id)
     VALUES (?,?,?,?,?,'created',?,?)`
  ).bind(crypto.randomUUID(), tenantId, spaceId, id, body.alias, callerUser || "system", projectId).run();
  return c.json({ id, alias: body.alias, scope: body.scope, project_id: projectId, user_id: userId, server_id: body.server_id, granted_scopes: scopes }, existing ? 200 : 201);
});

app.delete("/v1/spaces/:spaceId/connector-aliases/:aliasId", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  try { await revokeUserPortAliasBinding(c.env, tenantId, c.req.param("spaceId"), c.req.param("aliasId")); }
  catch (error) {
    const cleanupPending=error instanceof Error&&error.message==="userport_agentport_sync_cleanup_pending";
    return c.json({ error_code: cleanupPending?error.message:"agentport_connector_revocation_pending" }, cleanupPending?409:503);
  }
  const result = await c.env.PLATFORM_DB.prepare(
    "DELETE FROM connector_aliases WHERE id=? AND tenant_id=? AND space_id=?"
  ).bind(c.req.param("aliasId"), tenantId, c.req.param("spaceId")).run();
  return result.meta.changes === 1 ? c.json({ deleted: true }) : c.json({ error_code: "not_found", message: "Alias not found" }, 404);
});

// Resolve logical aliases on every call. Explicit personal/project scope never falls back to a
// broader shared account, and every key includes tenant + space before narrower dimensions.
app.post("/v1/spaces/:spaceId/connector-aliases/:alias/tools/call", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  let rawBody: string;
  let callBody: { tool_name?: string };
  try {
    rawBody = await readBoundedRequestText(c.req.raw, MAX_TOOL_CALL_REQUEST_BYTES);
  } catch (error) {
    return c.json({ error_code: error instanceof RequestBodyTooLargeError ? "request_body_too_large" : "invalid_request" }, error instanceof RequestBodyTooLargeError ? 413 : 400);
  }
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid body");
    callBody = parsed as { tool_name?: string };
  } catch {
    return c.json({ error_code: "invalid_request" }, 400);
  }
  const spaceId = c.req.param("spaceId");
  const projectId = c.req.header("x-naelao-project-id") ?? "";
  const userId = c.req.header("x-naelao-user-id") ?? "";
  const requiredScope = c.req.header("x-naelao-connector-scope") ?? "";
  if (requiredScope && !["space_shared", "project_bound", "user_personal"].includes(requiredScope)) {
    return c.json({ error_code: "bad_request", message: "Invalid connector scope" }, 400);
  }
  const storedRequiredScope = requiredScope === "space_shared" ? "space" : requiredScope === "project_bound" ? "project" : requiredScope === "user_personal" ? "user" : "";
  const row = await c.env.PLATFORM_DB.prepare(
    `SELECT id, server_id, scope, granted_scopes_json FROM connector_aliases
     WHERE tenant_id=? AND space_id=? AND alias=?
       AND ((scope='user' AND user_id=?) OR (scope='project' AND project_id=?) OR scope='space')
       AND (?='' OR scope=?)
     ORDER BY CASE scope WHEN 'user' THEN 3 WHEN 'project' THEN 2 ELSE 1 END DESC LIMIT 1`
  ).bind(tenantId, spaceId, c.req.param("alias"), userId, projectId, storedRequiredScope, storedRequiredScope)
    .first<{ id: string; server_id: string; scope: string; granted_scopes_json: string }>();
  if (!row) return c.json({ error_code: "not_found", message: "Connector alias not found in the requested scope" }, 404);
  // D11.8.7: the scope gate runs once, in the server route this forwards to (resolveServerToolGrant).
  await c.env.PLATFORM_DB.prepare(
    `INSERT INTO connector_alias_audit (id,tenant_id,space_id,alias_id,alias,action,actor_id,project_id)
     VALUES (?,?,?,?,?,'called',?,?)`
  ).bind(crypto.randomUUID(), tenantId, spaceId, row.id, c.req.param("alias"), userId || "system", projectId || null).run();
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-naelao-connector-scope", row.scope === "user" ? "personal" : row.scope === "project" ? "project" : "business");
  headers.set("x-naelao-connector-alias-id", row.id);
  return app.fetch(await resignForwardedRequest(new Request(
    `https://mcp-hub.internal/v1/spaces/${encodeURIComponent(spaceId)}/mcp-servers/${encodeURIComponent(row.server_id)}/tools/call`,
    { method: "POST", headers, body: rawBody }
  ), c.env.PLATFORM_SECRET), c.env, c.executionCtx);
});

// POST /v1/spaces/:spaceId/mcp-servers/:serverId/tools/call — proxy a tool call to an MCP server
// Internal: called by agent runtime
app.post("/v1/spaces/:spaceId/mcp-servers/:serverId/tools/call", async (c) => {
  const { tenantId } = getCallerIdentity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized", message: "Missing tenant" }, 401);
  const spaceId = c.req.param("spaceId");
  const serverId = c.req.param("serverId");
  if (await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, spaceId)) {
    return c.json({ error_code: "air_gap_egress_denied", message: "This space does not permit network connectors" }, 403);
  }

  const server = await c.env.PLATFORM_DB.prepare(
    "SELECT * FROM mcp_servers WHERE id = ? AND space_id = ? AND tenant_id = ? AND enabled = 1"
  )
    .bind(serverId, spaceId, tenantId)
    .first<McpServer>();

  if (!server) {
    return c.json({ error_code: "not_found", message: "MCP server not found or disabled" }, 404);
  }

  let body: { tool_name: string; input: Record<string, unknown> };
  try {
    const parsed: unknown = JSON.parse(await readBoundedRequestText(c.req.raw, MAX_TOOL_CALL_REQUEST_BYTES));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid body");
    const candidate = parsed as { tool_name?: unknown; input?: unknown };
    if (typeof candidate.tool_name !== "string" || !candidate.tool_name.trim()
      || !candidate.input || typeof candidate.input !== "object" || Array.isArray(candidate.input)) {
      return c.json({ error_code: "bad_request", message: "tool_name and object input are required" }, 400);
    }
    body = { tool_name: candidate.tool_name, input: candidate.input as Record<string, unknown> };
  } catch (error) {
    return c.json({ error_code: error instanceof RequestBodyTooLargeError ? "request_body_too_large" : "invalid_request" }, error instanceof RequestBodyTooLargeError ? 413 : 400);
  }
  if (!body.tool_name) {
    return c.json({ error_code: "bad_request", message: "tool_name is required" }, 400);
  }

  // Whose account this is comes first: no alias or bot grant can widen it.
  const owner = await checkConnectionOwner(c.env.PLATFORM_DB, server, { spaceId, tenantId, privateUserId: c.req.header(PRIVATE_USER_HEADER) ?? "" });
  if (owner) return c.json({ error_code: owner.errorCode, message: owner.message }, owner.status);

  // D11.8.7: the single scope gate for every tool call, alias-routed or direct by server id.
  const toolGrant = await resolveServerToolGrant(c.env.PLATFORM_DB, {
    tenantId, spaceId, serverId, userId: c.req.header("x-naelao-user-id") ?? "",
    projectId: c.req.header("x-naelao-project-id") ?? "", aliasId: c.req.header("x-naelao-connector-alias-id") ?? "",
    requestedScope: c.req.header("x-naelao-connector-scope") ?? "",
  });
  if (toolGrant.kind === "denied") {
    return c.json({ error_code: "connector_alias_required", message: "No connector alias visible to this caller grants this server" }, 403);
  }
  if (toolGrant.kind === "granted") {
    const missingScopes = missingToolScopes(body.tool_name, toolGrant.grantedScopes);
    if (missingScopes.length) {
      await c.env.PLATFORM_DB.prepare(
        `INSERT INTO connector_alias_audit (id,tenant_id,space_id,alias_id,alias,action,actor_id,project_id)
         VALUES (?,?,?,?,?,'scope_denied',?,?)`
      ).bind(crypto.randomUUID(), tenantId, spaceId, toolGrant.aliasId, server.name, c.req.header("x-naelao-user-id") || "system", c.req.header("x-naelao-project-id") || null).run();
      return c.json({
        error_code: "scope_upgrade_required",
        missing_scopes: missingScopes,
        authorization_url: `/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(server.name)}/oauth/start?scopes=${encodeURIComponent(missingScopes.join(" "))}`,
        card: { type: "scope_upgrade_required", alias: server.name, missing_scopes: missingScopes },
      }, 409);
    }
  }

  // Per-bot app permissions (bot_app_grants): no row = as before. Checked before DLP, AgentPort
  // authorization and any credential resolution, so a refused call never touches the provider.
  const callGrant = await checkBotAppGrant(c.env.PLATFORM_DB, {
    tenantId, spaceId, appKey: server.name, projectId: c.req.header("x-naelao-project-id") ?? "",
    userId: c.req.header("x-naelao-user-id") ?? "", operation: "call",
    kind: readActionKind(c.req.header(APP_GRANT_KIND_HEADER)),
    approved: c.req.header(APP_GRANT_APPROVED_HEADER) === "1",
  });
  if (!callGrant.ok) return c.json({ error_code: callGrant.errorCode, message: callGrant.message }, callGrant.status);

  // Scan the serialized structure at the final outbound boundary. Fail closed and never log
  // payload contents; aliases and custom MCP URLs cannot bypass this centralized gate.
  const dlp = scanAndScrubEgress(body.input);
  if (dlp.findings.length > 0) {
    const findings = dlp.findings.map(({ rule }) => rule);
    console.warn("[mcp-hub] outbound DLP blocked", { tenantId, spaceId, serverId, toolName: body.tool_name, findings, timestamp: new Date().toISOString() });
    return c.json({ error_code: "egress_dlp_blocked", message: "Connector payload contains protected data and was not sent", findings }, 422);
  }

  const connectorAuthorization = await authorizeUserPortConnectorTool({
    env: c.env, tenantId, spaceId, serverId, provider: server.connector_provider, aliasId: c.req.header("x-naelao-connector-alias-id") ?? null,
    toolName: body.tool_name, userId: c.req.header("x-naelao-user-id") ?? "",
    projectId: c.req.header("x-naelao-project-id") ?? "", runId: c.req.header("x-naelao-run-id") ?? "",
    requestBody: { tool_name: body.tool_name, input: body.input },
  });
  if (!connectorAuthorization.allowed) {
    return c.json({ error_code: connectorAuthorization.errorCode ?? "agentport_connector_action_denied" },
      (connectorAuthorization.status ?? 403) as 403 | 409 | 503);
  }

  // Provider-routed connectors skip SSRF/credential checks — route through provider API.
  // G-BF02: key resolution is BYO-credential-first, then Naelao's platform key.
  if (server.connector_provider === "composio") {
    const keyRes = await resolveProviderApiKey(server, c.env, c.req.header("x-naelao-agent-id") ?? "mcp-hub");
    if (!keyRes.ok) {
      return c.json({ error_code: keyRes.errorCode, message: keyRes.message }, keyRes.status);
    }
    if (!server.provider_connection_id) {
      return c.json({ error_code: "bad_request", message: "Provider connection_id missing" }, 400);
    }
    if (keyRes.source === "platform") {
      const reservation = await reservePlatformKeyUsage(c.env, tenantId, spaceId, server.connector_provider ?? "unknown");
      if (!reservation.ok) return c.json({ error_code: reservation.errorCode, message: "Platform connector usage could not be recorded; the call was not made." }, reservation.status);
    }
    const providerResult = await composioToolCall(server.provider_connection_id, body.tool_name, body.input, keyRes.apiKey);
    if (providerResult.error) {
      // Only Composio's status or our own fixed words: the body can quote the person's data.
      console.error({ event: "connector_call_failed", provider: "composio", reason: providerResult.code ?? (/^Composio (returned an invalid|reported)/.exec(providerResult.error)?.[0] ?? "provider_error") });
      return c.json({ error_code: "upstream_error", message: providerResult.error }, 502);
    }
    return c.json({ result: providerResult.result });
  }
  if (server.connector_provider === "pipedream") {
    if (!server.provider_connection_id) return c.json({ error_code: "bad_request", message: "Pipedream external user id missing" }, 400);
    try {
      const reservation = await reservePlatformKeyUsage(c.env, tenantId, spaceId, "pipedream");
      if (!reservation.ok) return c.json({ error_code: reservation.errorCode, message: "Platform connector usage could not be recorded; the call was not made." }, reservation.status);
      return c.json({ result: await pipedreamToolCall(c.env, server.provider_connection_id, body.tool_name, body.input) });
    } catch (error) {
      const message = (error as Error).message;
      if (message.includes("not configured")) return c.json({ error_code: "provider_not_configured", message: "Pipedream is not configured on this platform" }, 503);
      if (message.includes("token exchange failed")) return c.json({ error_code: "provider_auth_failed", message: "Pipedream platform authentication failed" }, 502);
      return c.json({ error_code: "upstream_error", message: "Pipedream action failed" }, 502);
    }
  }

  // S0.5: re-validate at CALL TIME, not just registration — see the tools/list handler above.
  // Checked before resolving credentials, same ordering rationale.
  const callTimeValidation = await validateMcpUrl(server.url);
  if (!callTimeValidation.ok) {
    return c.json({ error_code: "bad_request", message: `MCP server URL failed SSRF validation: ${callTimeValidation.message}` }, 400);
  }

  let headers: Record<string, string>;
  try {
    headers = await buildAuthHeaders(
      server, c.env, c.req.header("x-naelao-agent-id") ?? "mcp-hub", c.req.header("x-naelao-user-id") || undefined,
      readPreferScope(c.req.header("x-naelao-connector-scope")), c.req.header("x-naelao-project-id") || undefined
    );
  } catch (err) {
    const message = (err as Error).message;
    return c.json(message.startsWith("reauth_required") ? { error_code: "reauth_required", message: "This connection must be reconnected by its owner" } : { error_code: "credential_error", message }, 502);
  }
  await addManagedConnectorBoundaryHeaders(headers, server.url, c.env, tenantId, spaceId);

  // D11.M2.3: a tool result with isError stays a result for the caller; protocol errors map to 422/502.
  try {
    return c.json({ result: await callMcpTool(server.url, headers, body.tool_name, body.input, signedBoundaryFetch(c.env.PLATFORM_SECRET), sessionStoreFor(c.env, server.id, tenantId, spaceId, c.req.header("x-naelao-user-id") || null)) });
  } catch (error) {
    if (error instanceof McpProtocolError && error.code === "tool_error") return c.json({ error_code: "tool_error", message: error.message }, 422);
    console.error("[mcp-hub] tools/call failed:", errorLabel(error));
    return c.json({ error_code: "upstream_error", message: error instanceof McpProtocolError ? error.message : "Failed to reach MCP server" }, 502);
  }
});

app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));

/** D11.8.5: the stored session is keyed by tenant, space, server and acting user. */
function sessionStoreFor(env: Env, serverId: string, tenantId: string, spaceId: string, userId: string | null): McpSessionHandle | undefined {
  if (!env.MCP_SESSIONS) return undefined;
  return durableMcpSessionHandle(env.MCP_SESSIONS, mcpSessionKey({ tenantId, spaceId, serverId, userId }));
}

export default traceHandlers({ fetch: app.fetch }) satisfies ExportedHandler<Env>;
