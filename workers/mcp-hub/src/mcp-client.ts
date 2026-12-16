import { readBoundedResponseText } from "@naelao/http";
import type { McpSessionHandle } from "./mcp-session-store.js";

/**
 * MCP Streamable HTTP client (spec D11.M2.1 and D11.M2.2). Initializes a session, carries the
 * Mcp-Session-Id header, re-initializes once on a 404 session expiry, follows tools/list cursors
 * with a loop guard, and parses JSON or text/event-stream responses.
 */

export const MCP_PROTOCOL_VERSION = "2025-03-26";
const ACCEPT = "application/json, text/event-stream";
export const MCP_MAX_TOOLS = 1000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 30_000;

export type McpFetch = (input: string, init?: RequestInit) => Promise<Response>;

export class McpProtocolError extends Error {
  constructor(readonly code: string, message: string = code) {
    super(message);
    this.name = "McpProtocolError";
  }
}

/** The registered base URL gets `/mcp` appended exactly once. A URL already ending in `/mcp` is used as-is. */
export function endpointUrl(base: string): string {
  const url = new URL(base);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/mcp") ? path : `${path}/mcp`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

interface Rpc { jsonrpc: "2.0"; id?: number | string; method: string; params?: Record<string, unknown> }
interface RpcReply { id?: number | string; result?: unknown; error?: { message?: string; code?: number } }

let nextId = 1;

async function send(
  fetchImpl: McpFetch,
  url: string,
  headers: Record<string, string>,
  session: string | null,
  message: Rpc,
  timeoutMs: number,
): Promise<Response> {
  return fetchImpl(url, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      accept: ACCEPT,
      "mcp-protocol-version": MCP_PROTOCOL_VERSION,
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify(message),
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** Pick the reply for `id` from a JSON body or an SSE stream; progress notifications are ignored. */
async function readReply(resp: Response, id: number): Promise<RpcReply> {
  const type = resp.headers.get("content-type") ?? "";
  const text = await readBoundedResponseText(resp, MAX_PAGE_BYTES);
  if (!type.includes("text/event-stream")) {
    return JSON.parse(text) as RpcReply;
  }
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data) continue;
    let message: RpcReply;
    try { message = JSON.parse(data) as RpcReply; } catch { continue; }
    if (message.id === id && (message.result !== undefined || message.error !== undefined)) return message;
  }
  throw new McpProtocolError("no_matching_response", "MCP stream ended without a response");
}

class Session {
  private sessionId: string | null = null;
  private initialized = false;
  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly fetchImpl: McpFetch,
    /** D11.8.5: optional stored session id, shared across calls for the same server and user. */
    private readonly store?: McpSessionHandle,
  ) {}

  async initialize(): Promise<void> {
    const id = nextId++;
    const resp = await send(this.fetchImpl, this.url, this.headers, null, {
      jsonrpc: "2.0", id, method: "initialize",
      params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "naelao-mcp-hub", version: "1" } },
    }, LIST_TIMEOUT_MS);
    if (!resp.ok) throw new McpProtocolError("initialize_failed", `MCP server returned ${resp.status} to initialize`);
    const reply = await readReply(resp, id);
    if (reply.error) throw new McpProtocolError("initialize_failed", reply.error.message ?? "initialize failed");
    this.sessionId = resp.headers.get("mcp-session-id");
    if (this.store && this.sessionId) await this.store.set(this.sessionId);
    await this.fetchImpl(this.url, {
      method: "POST",
      headers: { ...this.headers, "content-type": "application/json", accept: ACCEPT, "mcp-protocol-version": MCP_PROTOCOL_VERSION, ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      redirect: "manual",
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    }).then((r) => r.body?.cancel().catch(() => undefined));
  }

  /** One request; on a 404 (expired session) re-initializes and retries exactly once. */
  async request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (!this.initialized) {
      const cached = this.store ? await this.store.get() : null;
      if (cached) {
        this.sessionId = cached;
      } else {
        await this.initialize();
      }
      this.initialized = true;
    }
    let retried = false;
    for (;;) {
      const id = nextId++;
      const resp = await send(this.fetchImpl, this.url, this.headers, this.sessionId, { jsonrpc: "2.0", id, method, params }, timeoutMs);
      if (resp.status === 404 && !retried && this.sessionId !== null) {
        await resp.body?.cancel().catch(() => undefined);
        retried = true;
        await this.initialize();
        continue;
      }
      if (resp.status >= 300 && resp.status < 400) throw new McpProtocolError("upstream_redirect", "MCP server redirected; redirects are not followed");
      if (!resp.ok) throw new McpProtocolError("upstream_error", `MCP server returned ${resp.status}`);
      const reply = await readReply(resp, id);
      if (reply.error) throw new McpProtocolError("tool_error", reply.error.message ?? "MCP error");
      return reply.result;
    }
  }

}

interface ToolListPage { tools?: unknown[]; nextCursor?: string }

/** List every tool, following nextCursor up to MCP_MAX_TOOLS. A repeated cursor stops with tool_list_cursor_loop. */
export async function listAllMcpTools(
  base: string,
  headers: Record<string, string>,
  fetchImpl: McpFetch = (input, init) => fetch(input, init),
  store?: McpSessionHandle,
): Promise<unknown[]> {
  const session = new Session(endpointUrl(base), headers, fetchImpl, store);
  const tools: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const params: Record<string, unknown> = cursor === undefined ? {} : { cursor };
    const page = (await session.request("tools/list", params, LIST_TIMEOUT_MS)) as ToolListPage;
    for (const tool of page.tools ?? []) {
      if (tools.length >= MCP_MAX_TOOLS) return tools;
      tools.push(tool);
    }
    if (!page.nextCursor) return tools;
    if (seen.has(page.nextCursor)) throw new McpProtocolError("tool_list_cursor_loop", "MCP server repeated a tools/list cursor");
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

/** Call one tool. An isError result is returned as-is so the caller can present it as a tool error. */
export async function callMcpTool(
  endpoint: string,
  headers: Record<string, string>,
  name: string,
  args: unknown,
  fetchImpl: McpFetch = (input, init) => fetch(input, init),
  store?: McpSessionHandle,
): Promise<unknown> {
  const session = new Session(endpointUrl(endpoint), headers, fetchImpl, store);
  return session.request("tools/call", { name, arguments: args }, CALL_TIMEOUT_MS);
}
