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

// A provider catalogue entry overflowed the tool-output limit and named actions by their display titles.
describe("mcp.list_tools on a provider catalogue", () => {
  const catalogue = Array.from({ length: 60 }, (_, index) => ({
    slug: index === 41 ? "GMAIL_FETCH_EMAILS" : `GMAIL_ACTION_${index}`, name: index === 41 ? "Fetch emails" : `Action ${index}`,
    description: "Lists messages. A long second paragraph of guidance.",
    input_parameters: { required: ["query"], properties: { query: { type: "string", description: "Search text. More words." }, max_results: { type: "integer" } } },
    output_parameters: { properties: { data: { properties: { messages: { type: "array", description: "x".repeat(2_000), items: { properties: { subject: { type: "string" }, messageId: { type: "string" } } } }, nextPageToken: { type: "string" } } }, error: { type: "string" } } },
  }));
  const hub = vi.fn(async (input: Request | string) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    return Response.json(path.endsWith("/mcp-servers") ? { data: [{ id: "srv1", name: "gmail" }] } : { tools: catalogue });
  });
  const ctx = { env: { spaceId: "s1", tenantId: "t1", agentId: "a1", userId: "u1", platformSecret: "secret", mcpHubWorker: { fetch: hub } } } as never;
  const listTools = mcpConnector.operations["list_tools"]!;

  it("answers without a search with the callable names only", async () => {
    const listed = await listTools({ server: "gmail" }, ctx) as { names: string[] };
    expect(listed.names).toHaveLength(60);
    expect(listed.names).toContain("GMAIL_FETCH_EMAILS");
    expect(JSON.stringify(listed).length).toBeLessThan(2_000);
  });

  it("answers a search with the matches' parameters and nothing else", async () => {
    const found = await listTools({ server: "gmail", search: "fetch emails" }, ctx) as { tools: unknown[] };
    expect(found.tools[0]).toEqual({ name: "GMAIL_FETCH_EMAILS", description: "Lists messages.", required: ["query"], returns: "result{messages[{subject,messageId}],nextPageToken}",
      params: { query: "string: Search text.", max_results: "integer" } });
    expect(JSON.stringify(found).length).toBeLessThan(2_500);
  });
});
