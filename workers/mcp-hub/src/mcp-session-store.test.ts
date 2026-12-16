import { describe, expect, it, vi } from "vitest";
import { listAllMcpTools, callMcpTool, type McpFetch } from "./mcp-client.js";
import { durableMcpSessionHandle, McpSessionDO, mcpSessionKey, type McpSessionHandle } from "./mcp-session-store.js";

// Spec D11.8.5: one MCP session per server and account is reused across calls; a 404 on the
// cached id re-initializes exactly once and replaces the stored id. Fake upstream only.

function fakeNamespace() {
  const instances = new Map<string, McpSessionDO>();
  const storageFor = () => {
    const data = new Map<string, unknown>();
    return {
      get: async (k: string) => data.get(k),
      put: async (k: string, v: unknown) => { data.set(k, v); },
      delete: async (k: string) => data.delete(k),
    };
  };
  const namespace = {
    idFromName: (name: string) => name,
    get: (id: string) => {
      if (!instances.has(id)) instances.set(id, new McpSessionDO({ storage: storageFor() } as unknown as DurableObjectState));
      const instance = instances.get(id)!;
      return { fetch: (input: string, init?: RequestInit) => instance.fetch(new Request(input, init)) };
    },
  };
  return namespace as unknown as DurableObjectNamespace;
}

/** Upstream that issues session "s1", "s2"... and rejects an id it no longer knows with 404. */
function upstream(live: Set<string>) {
  let issued = 0;
  const initializeCalls = { count: 0 };
  const fetchImpl = vi.fn<McpFetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    const sessionHeader = new Headers(init?.headers).get("mcp-session-id");
    if (body.method === "initialize") {
      initializeCalls.count += 1;
      issued += 1;
      const id = `s${issued}`;
      live.add(id);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), {
        status: 200, headers: { "content-type": "application/json", "mcp-session-id": id },
      });
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (sessionHeader && !live.has(sessionHeader)) return new Response("gone", { status: 404 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "t" }] } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  });
  return { fetchImpl, initializeCalls, live };
}

describe("MCP session store (D11.8.5)", () => {
  it("reuses the stored session across calls for the same server and user", async () => {
    const ns = fakeNamespace();
    const handle = durableMcpSessionHandle(ns, mcpSessionKey({ tenantId: "t", spaceId: "s", serverId: "srv", userId: "u" }));
    const up = upstream(new Set());
    await listAllMcpTools("https://mcp.example.test", {}, up.fetchImpl, handle);
    await listAllMcpTools("https://mcp.example.test", {}, up.fetchImpl, handle);
    expect(up.initializeCalls.count).toBe(1);
    expect(await handle.get()).toBe("s1");
  });

  it("re-initializes once when the stored session has expired, and stores the new id", async () => {
    const ns = fakeNamespace();
    const handle = durableMcpSessionHandle(ns, mcpSessionKey({ tenantId: "t", spaceId: "s", serverId: "srv" }));
    const up = upstream(new Set());
    await handle.set("expired-id");
    const tools = await callMcpTool("https://mcp.example.test", {}, "t", {}, up.fetchImpl, handle);
    expect(tools).toMatchObject({ tools: [{ name: "t" }] });
    expect(up.initializeCalls.count).toBe(1);
    expect(await handle.get()).toBe("s1");
  });

  it("keeps sessions for different users or servers apart", () => {
    const a = mcpSessionKey({ tenantId: "t", spaceId: "s", serverId: "srv", userId: "u1" });
    const b = mcpSessionKey({ tenantId: "t", spaceId: "s", serverId: "srv", userId: "u2" });
    const c = mcpSessionKey({ tenantId: "t", spaceId: "s", serverId: "other", userId: "u1" });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("clear removes the stored id", async () => {
    const handle: McpSessionHandle = durableMcpSessionHandle(fakeNamespace(), "k");
    await handle.set("s9");
    await handle.clear();
    expect(await handle.get()).toBeNull();
  });
});
