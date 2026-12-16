import { describe, expect, it, vi } from "vitest";
import { McpProtocolError, callMcpTool, endpointUrl, listAllMcpTools } from "./mcp-client.js";

type Req = { method: string; id?: number | string; params?: Record<string, unknown> };

/** Minimal Streamable HTTP MCP server fake. `script` lets each test shape responses. */
function fakeServer(opts: {
  tools?: (cursor: string | undefined) => { tools: unknown[]; nextCursor?: string };
  callMode?: "json" | "sse";
  expireSessionOnce?: boolean;
  sessionExpiredAlways?: boolean;
} = {}) {
  let sessionCounter = 0;
  let currentSession = "sess-1";
  let expired = false;
  let expiredOnce = false;
  const seen: Array<{ url: string; session: string | null; method: string }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Req;
    const session = new Headers(init?.headers).get("mcp-session-id");
    seen.push({ url, session, method: body.method });
    const accept = new Headers(init?.headers).get("accept") ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      return new Response("not acceptable", { status: 406 });
    }
    if (body.method === "initialize") {
      sessionCounter++;
      currentSession = `sess-${sessionCounter}`;
      expired = false;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: {} } }), {
        status: 200, headers: { "content-type": "application/json", "mcp-session-id": currentSession },
      });
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (opts.sessionExpiredAlways || (opts.expireSessionOnce && !expiredOnce && body.method !== "initialize")) {
      expired = true;
      expiredOnce = true;
      return new Response("session not found", { status: 404 });
    }
    if (session !== currentSession) return new Response("missing session", { status: 400 });
    if (body.method === "tools/list") {
      const cursor = body.params?.cursor as string | undefined;
      const page = opts.tools ? opts.tools(cursor) : { tools: [{ name: "t" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: page }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (body.method === "tools/call") {
      const result = { content: [{ type: "text", text: "ok" }], isError: false };
      if (opts.callMode === "sse") {
        const sse = [
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\n`,
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n`,
        ].join("\n");
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    return new Response("unknown", { status: 400 });
  });
  return { fetchImpl, seen };
}

const headers = { authorization: "Bearer token-x" };

describe("endpointUrl (D11.M2.1)", () => {
  it("appends /mcp to a base URL and never doubles it", () => {
    expect(endpointUrl("https://srv.example")).toBe("https://srv.example/mcp");
    expect(endpointUrl("https://srv.example/")).toBe("https://srv.example/mcp");
    expect(endpointUrl("https://srv.example/mcp")).toBe("https://srv.example/mcp");
    expect(endpointUrl("https://srv.example/mcp/")).toBe("https://srv.example/mcp");
  });
});

describe("listAllMcpTools (D11.M2.2)", () => {
  it("initializes, sends the initialized notification and carries the session id", async () => {
    const { fetchImpl, seen } = fakeServer();
    const tools = await listAllMcpTools("https://srv.example", headers, fetchImpl);
    expect(tools).toEqual([{ name: "t" }]);
    expect(seen.map((s) => s.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(seen[2]!.session).toBe("sess-1");
    expect(seen[0]!.url).toBe("https://srv.example/mcp");
  });

  it("follows nextCursor across three pages of 120 tools", async () => {
    const page = (n: number) => Array.from({ length: 120 }, (_, i) => ({ name: `p${n}-${i}` }));
    const { fetchImpl } = fakeServer({
      tools: (cursor) => cursor === undefined ? { tools: page(1), nextCursor: "c1" }
        : cursor === "c1" ? { tools: page(2), nextCursor: "c2" }
          : { tools: page(3) },
    });
    expect(await listAllMcpTools("https://srv.example", headers, fetchImpl)).toHaveLength(360);
  });

  it("stops with tool_list_cursor_loop when the server repeats a cursor", async () => {
    const { fetchImpl } = fakeServer({
      tools: (cursor) => ({ tools: [{ name: `x-${cursor ?? "start"}` }], nextCursor: "same" }),
    });
    await expect(listAllMcpTools("https://srv.example", headers, fetchImpl))
      .rejects.toMatchObject({ code: "tool_list_cursor_loop" });
  });

  it("caps the listing at 1000 tools", async () => {
    let n = 0;
    const { fetchImpl } = fakeServer({
      tools: (cursor) => ({ tools: Array.from({ length: 300 }, () => ({ name: `t${n++}` })), nextCursor: `c${cursor ?? 0}-${n}` }),
    });
    const tools = await listAllMcpTools("https://srv.example", headers, fetchImpl);
    expect(tools.length).toBe(1000);
  });

  it("re-initializes once when the session expires, and does not loop", async () => {
    const once = fakeServer({ expireSessionOnce: true });
    expect(await listAllMcpTools("https://srv.example", headers, once.fetchImpl)).toEqual([{ name: "t" }]);
    const always = fakeServer({ sessionExpiredAlways: true });
    await expect(listAllMcpTools("https://srv.example", headers, always.fetchImpl))
      .rejects.toBeInstanceOf(McpProtocolError);
    expect(always.seen.filter((s) => s.method === "initialize")).toHaveLength(2);
  });
});

describe("callMcpTool (D11.M2.1, D11.M2.3)", () => {
  it("returns the JSON result", async () => {
    const { fetchImpl } = fakeServer();
    const result = await callMcpTool("https://srv.example/mcp", headers, "t", {}, fetchImpl);
    expect(result).toMatchObject({ content: [{ text: "ok" }], isError: false });
  });

  it("parses an SSE response, ignoring progress notifications, and returns the matching result", async () => {
    const { fetchImpl } = fakeServer({ callMode: "sse" });
    const result = await callMcpTool("https://srv.example", headers, "t", {}, fetchImpl);
    expect(result).toMatchObject({ content: [{ text: "ok" }] });
  });

  it("returns isError results to the caller rather than treating them as success", async () => {
    const fetchImpl = vi.fn(async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Req;
      if (body.method === "initialize") return new Response("{\"result\":{}}", { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s" } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: "nope" }] } }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const result = await callMcpTool("https://srv.example", headers, "t", {}, fetchImpl) as { isError: boolean };
    expect(result.isError).toBe(true);
  });
});
