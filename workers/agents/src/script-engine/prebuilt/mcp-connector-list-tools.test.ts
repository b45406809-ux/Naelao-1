import { describe, expect, it, vi } from "vitest";
import { mcpConnector } from "./mcp-connector.js";

// D11.8.14: a bot can search a large app's tools instead of receiving every schema.
describe("mcp.list_tools search", () => {
  it("sends the search to the hub and lists everything without one", async () => {
    const paths: string[] = [];
    const fetch = vi.fn(async (input: Request | string, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const path = url.pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
      paths.push(path + url.search);
      return Response.json(path === "/mcp-servers" ? { data: [{ id: "srv1", name: "crm" }] } : { tools: [], init: init?.method });
    });
    const ctx = { env: { spaceId: "s1", tenantId: "t1", agentId: "a1", userId: "u1", platformSecret: "secret", mcpHubWorker: { fetch } } } as never;
    const listTools = mcpConnector.operations["list_tools"]!;
    await listTools({ server: "crm", search: "send an invoice" }, ctx);
    await listTools({ server: "crm" }, ctx);
    expect(paths.filter((path) => path.includes("/tools"))).toEqual(["/mcp-servers/srv1/tools?q=send%20an%20invoice", "/mcp-servers/srv1/tools"]);
  });
});
