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

  const app = Array.from({ length: 40 }, (_, index) => ({ name: index === 33 ? "create_lead" : `export_report_${index}`, description: "" }));
  const hub = (paths: string[]) => vi.fn(async (input: Request | string) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
    paths.push(path + url.search);
    return Response.json(path === "/mcp-servers" ? { data: [{ id: "srv1", name: "crm" }] } : { tools: app, disclosure: "full", total: app.length });
  });
  const context = (paths: string[], embedTexts: (texts: string[]) => Promise<number[][]>) =>
    ({ env: { spaceId: "s1", tenantId: "t1", agentId: "a1", userId: "u1", platformSecret: "secret", mcpHubWorker: { fetch: hub(paths) }, embedTexts } }) as never;

  it("ranks a large app's tools by meaning, returning ten in full and the other names", async () => {
    // The stand-in embedder puts "possible customer" and "lead" in the same direction.
    const embedTexts = vi.fn(async (texts: string[]) => texts.map((text) => /lead|possible customer/.test(text) ? [1, 0] : [0, 1]));
    const found = await mcpConnector.operations["list_tools"]!({ server: "crm", search: "add a possible customer" }, context([], embedTexts)) as
      { tools: { name: string }[]; other_names: string[]; disclosure: string; total: number };
    expect(found).toMatchObject({ disclosure: "search", total: 40 });
    expect(found.tools).toHaveLength(10);
    expect(found.tools[0]!.name).toBe("create_lead");
    expect(found.other_names).toHaveLength(30);
  });

  it("falls back to the hub's word matching when embedding fails", async () => {
    const paths: string[] = [];
    await mcpConnector.operations["list_tools"]!({ server: "crm", search: "lead" }, context(paths, async () => { throw new Error("down"); }));
    expect(paths.at(-1)).toBe("/mcp-servers/srv1/tools?q=lead");
  });
});
