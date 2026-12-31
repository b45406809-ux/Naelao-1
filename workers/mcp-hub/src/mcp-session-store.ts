/**
 * MCP session store (spec D11.8.5). Holds only the Mcp-Session-Id that an upstream server issued,
 * keyed by tenant, space, server and acting user, so a later call reuses the session instead of
 * initializing again. It never holds credentials. A stale id is refused with 404 by the upstream
 * server and the client re-initializes once (mcp-client.ts), so the store only has to be a hint.
 */

import { traced, traceClass } from "../../../packages/tracing/src/index.js";
export interface McpSessionHandle {
  get(): Promise<string | null>;
  set(sessionId: string): Promise<void>;
  clear(): Promise<void>;
}

/** Stable key: a session is only ever reused by the same tenant, space, server and user. */
export function mcpSessionKey(parts: { tenantId: string; spaceId: string; serverId: string; userId?: string | null }): string {
  return JSON.stringify([parts.tenantId, parts.spaceId, parts.serverId, parts.userId ?? "shared"]);
}

const SESSION_PATH = "https://mcp-session.internal/session";
const MAX_SESSION_ID_LENGTH = 512;

/** Durable Object that stores one session id under its own name (the store key). */
export class McpSessionDO {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/session") return new Response("not found", { status: 404 });
    if (request.method === "GET") {
      const sessionId = (await this.state.storage.get<string>("sessionId")) ?? null;
      return Response.json({ sessionId });
    }
    if (request.method === "PUT") {
      const body = await request.json<{ sessionId?: unknown }>().catch(() => ({} as { sessionId?: unknown }));
      if (typeof body.sessionId !== "string" || body.sessionId.length === 0 || body.sessionId.length > MAX_SESSION_ID_LENGTH) {
        return Response.json({ error_code: "invalid_session_id" }, { status: 400 });
      }
      await this.state.storage.put("sessionId", body.sessionId);
      return new Response(null, { status: 204 });
    }
    if (request.method === "DELETE") {
      await this.state.storage.delete("sessionId");
      return new Response(null, { status: 204 });
    }
    return new Response("method not allowed", { status: 405 });
  }
}
traceClass(McpSessionDO);

/** Binds a handle to the Durable Object named by the store key. */
export function durableMcpSessionHandle(namespace: DurableObjectNamespace, key: string): McpSessionHandle {
  const stub = () => namespace.get(namespace.idFromName(key));
  return {
    async get() {
      const response = await traced(stub()).fetch(SESSION_PATH);
      if (!response.ok) return null;
      const body = await response.json<{ sessionId?: string | null }>();
      return typeof body.sessionId === "string" ? body.sessionId : null;
    },
    async set(sessionId: string) {
      await traced(stub()).fetch(SESSION_PATH, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId }) });
    },
    async clear() {
      await traced(stub()).fetch(SESSION_PATH, { method: "DELETE" });
    },
  };
}
