import { readBoundedResponseJson, readBoundedResponseText } from "@naelao/http";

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
}

/** Runs one tool on a connected account. Never throws: failures come back as `error`. */
export async function composioToolCall(
  connectionId: string,
  toolName: string,
  input: Record<string, unknown>,
  apiKey: string,
): Promise<ComposioToolCallResult> {
  const resp = await fetch(`${API_BASE}/tools/execute/${encodeURIComponent(toolName)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({ connected_account_id: connectionId, arguments: input }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) {
    const text = await readBoundedResponseText(resp, 8 * 1024).catch(() => "");
    return { error: `Composio returned ${resp.status}: ${text.slice(0, 200)}` };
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

/** Lists the tools of a connected account's toolkit. v3 lists by toolkit, so the account is resolved first. */
export async function composioListTools(connectionId: string, apiKey: string): Promise<{ tools: unknown[] }> {
  const acctResp = await fetch(`${API_BASE}/connected_accounts/${encodeURIComponent(connectionId)}`, {
    headers: { "x-api-key": apiKey }, signal: AbortSignal.timeout(15_000),
  });
  if (!acctResp.ok) return { tools: [] };
  const acct = await readBoundedResponseJson<{ toolkit?: { slug?: string } }>(acctResp, MAX_PROVIDER_JSON_BYTES);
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
