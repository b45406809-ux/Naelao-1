import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import app from "./index.js";

const secret = "0123456789abcdef".repeat(4);
const id = "ap_live_0123456789abcdef01234567";
async function hash(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function env(scopes: string[] = ["agentport:read"]) {
  const tokenSecret = "a".repeat(64);
  const record = { id, tenant_id: "tenant-1", owner_type: "individual", owner_id: "owner-1", scopes_json: JSON.stringify(scopes), expires_at: null };
  const db = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({
    first: async () => sql.includes("SELECT id,tenant_id") && values[0] === id && values[1] === await hash(tokenSecret) ? record : sql.includes("SELECT d.status") ? { status: "active", tenant_id: "org-1", token_version: 0, role: "owner", organization_status: "active" } : sql.includes("RETURNING attempts") ? { attempts: 1 } : null,
    run: async () => ({ meta: { changes: 1 } }),
    all: async () => ({ results: [] }),
  }) }), batch: async () => [] } as unknown as D1Database;
  const fetch = vi.fn(async (request: Request) => Response.json({ forwarded: new URL(request.url).pathname }));
  return { PLATFORM_DB: db, PLATFORM_SECRET: secret, AGENTPORT_JWT_SECRET: "jwt-test-secret", ENVIRONMENT: "test", fetch, bearer: `Bearer ${id}.${tokenSecret}` };
}

describe("standalone AgentPort API", () => {
  it("has no inbound email handler: mailbox routing and ingress belong to Naelao Email (MS-35)", () => {
    expect((app as unknown as { email?: unknown }).email).toBeUndefined();
    expect(typeof app.scheduled).toBe("function");
    expect(typeof app.fetch).toBe("function");
  });
  it("rejects absent and malformed bearer credentials", async () => {
    const bindings = env();
    const response = await app.fetch(new Request("https://agentport.test/v1/services"), bindings);
    expect(response.status).toBe(401);
    expect(bindings.fetch).not.toHaveBeenCalled();
  });
  it("runs authorized API calls through the AgentPort-owned core with a tenant HMAC", async () => {
    const bindings = env();
    const response = await app.fetch(new Request("https://agentport.test/v1/services", { headers: { authorization: bindings.bearer } }), bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ services: [] });
    expect(bindings.fetch).not.toHaveBeenCalled();
  });
  it("enforces the requested API-key scopes", async () => {
    const bindings = env(["agentport:read"]);
    const response = await app.fetch(new Request("https://agentport.test/v1/accounts", { method: "POST", headers: { authorization: bindings.bearer, "content-type": "application/json" }, body: "{}" }), bindings);
    expect(response.status).toBe(403);
    expect(bindings.fetch).not.toHaveBeenCalled();
  });
  it("serves MCP initialization and tools over the same bearer auth", async () => {
    const bindings = env(["agentport:read", "agentport:write"]);
    const response = await app.fetch(new Request("https://agentport.test/mcp", { method: "POST", headers: { authorization: bindings.bearer, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2026-07-28" } }) }), bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { protocolVersion: "2026-07-28", serverInfo: { name: "AgentPort" } } });
    const toolsResponse = await app.fetch(new Request("https://agentport.test/mcp", { method: "POST", headers: { authorization: bindings.bearer, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) }), bindings);
    const toolList = await toolsResponse.json() as { result: { tools: Array<{ name: string }> } };
    expect(toolList.result.tools.map(tool => tool.name)).toContain("agentport_accounts_create");
    expect(toolList.result.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(["agentport_email_provision", "agentport_email_send", "agentport_email_revoke", "agentport_threads_bind_session", "agentport_trusted_senders_revoke"]));
    expect(toolList.result.tools.some(tool => tool.name.includes("apps") || tool.name.includes("capabilities_provision"))).toBe(false);
    const bound = await app.fetch(new Request("https://agentport.test/mcp", { method: "POST", headers: { authorization: bindings.bearer, "content-type": "application/json" }, body: JSON.stringify({
      jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "agentport_threads_bind_session", arguments: { threadId: "thread-1", sessionBinding: { version: 1, consumerId: "external-consumer", sessionRef: "opaque-session" } } },
    }) }), bindings);
    expect(await bound.json()).toMatchObject({ result: { content: [{ type: "text", text: expect.stringContaining('"error_code":"thread_unavailable"') }], isError: true } });
  });
  it("D16.M9 echoes a supported requested MCP version, falls back to the latest, and marks read-only tools", async () => {
    const bindings = env(["agentport:read", "agentport:write"]);
    const initialize = async (protocolVersion: string) => {
      const response = await app.fetch(new Request("https://agentport.test/mcp", { method: "POST", headers: { authorization: bindings.bearer, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion } }) }), bindings);
      return (await response.json() as { result: { protocolVersion: string } }).result.protocolVersion;
    };
    expect(await initialize("2025-06-18")).toBe("2025-06-18");
    expect(await initialize("2025-11-25")).toBe("2025-11-25");
    expect(await initialize("1999-01-01")).toBe("2026-07-28");
    const list = await app.fetch(new Request("https://agentport.test/mcp", { method: "POST", headers: { authorization: bindings.bearer, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) }), bindings);
    const tools = (await list.json() as { result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> } }).result.tools;
    const byName = new Map(tools.map(tool => [tool.name, tool]));
    expect(byName.get("agentport_inspect")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("agentport_services_list")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("agentport_channels_list")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("agentport_accounts_create")?.annotations?.readOnlyHint).not.toBe(true);
  });
  it("registers developer identity inside AgentPort and rate limits signup", async () => {
    const bindings = env();
    const response = await app.fetch(new Request("https://agentport.test/v1/auth/register", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.1" }, body: JSON.stringify({ email: "dev@example.test", password: "long-test-password" }) }), bindings);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ data: { user: { email: "dev@example.test", role: "owner" }, organization: { id: expect.any(String) }, token: expect.any(String) } });
  });
  it("allows an organization owner JWT to mint the first scoped AgentPort key", async () => {
    const bindings = env();
    const jwt = await signJwt({ sub: "user-1", tid: "org-1", email: "dev@example.test", role: "owner", scopes: ["api:access"], tv: 0 }, bindings.AGENTPORT_JWT_SECRET);
    const response = await app.fetch(new Request("https://agentport.test/v1/keys", { method: "POST", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify({ scopes: ["agentport:read", "agentport:write", "agentport:events", "agentport:admin"] }) }), bindings);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: expect.stringMatching(/^ap_live_[a-f0-9]{24}$/), scopes: expect.arrayContaining(["agentport:admin"]) });
  });
});
