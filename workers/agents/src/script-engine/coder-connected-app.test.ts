import { describe, expect, it, vi } from "vitest";
import { ScriptToolSurface } from "./tool-surface.js";
import { findRosterWorker } from "./worker-roster.js";
import type { ScriptEngineEnv } from "./types.js";

// The owner's scripted Gmail search went to the coder helper, which had no way to reach a connected app.
describe("a scripted search of a connected app", () => {
  it("runs from a Bash loop with the coder helper's tools", async () => {
    const sent: unknown[] = [];
    const fetch = vi.fn(async (input: Request | string) => {
      const request = input as Request;
      const path = new URL(request.url).pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
      if (path === "/mcp-servers") return Response.json({ data: [{ id: "srv1", name: "gmail" }] });
      if (path === "/connector-aliases") return Response.json({ data: [] });
      sent.push(await request.json());
      return Response.json({ result: { messages: [] } });
    });
    const env = { spaceId: "space", agentId: "agent", tenantId: "tenant", platformSecret: "secret", mcpHubWorker: { fetch }, justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }), put: async () => null, delete: async () => undefined },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const tools = new ScriptToolSurface(env, findRosterWorker("coder")!.prebuilts);
    const result = await tools.run("Bash", { commands: `ok=0; for i in 1 2 3; do naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS","params":{"max_results":1}}' >/dev/null && ok=$((ok+1)); done; echo $ok` });
    expect(result).toMatchObject({ ok: true, output: { stdout: "3\n" } });
    expect(sent).toEqual(Array.from({ length: 3 }, () => ({ tool_name: "GMAIL_FETCH_EMAILS", input: { max_results: 1 } })));
  });

  // The line the coder's tips give for many lookups has to work in its shell as written.
  it("runs many lookups from one line", async () => {
    const sent: { input: { query: string } }[] = [];
    const fetch = vi.fn(async (input: Request | string) => {
      const request = input as Request;
      const path = new URL(request.url).pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
      if (path === "/mcp-servers") return Response.json({ data: [{ id: "srv1", name: "gmail", connector_provider: "composio" }] });
      if (path.endsWith("/tools")) return Response.json({ tools: [{ slug: "GMAIL_FETCH_EMAILS", tags: ["readOnlyHint"] }] });
      if (path === "/connector-aliases") return Response.json({ data: [] });
      sent.push(await request.json() as { input: { query: string } });
      return Response.json({ result: { messages: [{ messageId: "m", messageText: "x".repeat(900) }] } });
    });
    const env = { spaceId: "space", agentId: "agent", tenantId: "tenant", platformSecret: "secret", mcpHubWorker: { fetch }, justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }), put: async () => null, delete: async () => undefined },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const tools = new ScriptToolSurface(env, findRosterWorker("coder")!.prebuilts);
    const line = findRosterWorker("coder")!.tips!.match(/`(naelao op mcp\.call [^`]+)`/)![1]!.replace("APP", "gmail").replace("TOOL", "GMAIL_FETCH_EMAILS");
    // The counts alone are short; the whole answer would be put away, which this test has no store for.
    const counted = await tools.run("Bash", { commands: `${line} | jq -c 'del(.results)'` });
    expect(counted).toMatchObject({ ok: true, output: { stdout: expect.stringContaining('"total":100,"succeeded":100,"failed":0') } });
    expect(sent).toHaveLength(100);
    expect(sent.at(-1)!.input.query).toMatch(/^newer_than:/);
    expect(new Set(sent.map((body) => body.input.query)).size).toBe(100);
  });

  it("points a long loop to the batched call, and looks the app up once", async () => {
    const paths: string[] = [];
    const fetch = vi.fn(async (input: Request | string) => {
      const request = input as Request;
      const path = new URL(request.url).pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
      paths.push(path);
      if (path === "/mcp-servers") return Response.json({ data: [{ id: "srv1", name: "gmail" }] });
      if (path === "/connector-aliases") return Response.json({ data: [] });
      return Response.json({ result: { messages: [] } });
    });
    const env = { spaceId: "space", agentId: "agent", tenantId: "tenant", platformSecret: "secret", mcpHubWorker: { fetch }, justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }), put: async () => null, delete: async () => undefined },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const tools = new ScriptToolSurface(env, findRosterWorker("coder")!.prebuilts);
    const result = await tools.run("Bash", { commands: `for i in $(seq 1 10); do naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS","params":{}}' >/dev/null; done` });
    expect(result).toMatchObject({ ok: true, output: { stderr: expect.stringContaining("params_list") } });
    expect(paths.filter((path) => path === "/mcp-servers")).toHaveLength(1);
    expect(paths.filter((path) => path === "/connector-aliases")).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/tools/call"))).toHaveLength(10);
  });

  it("hands a loop short answers that say how to get the rest, and whole ones when asked", async () => {
    const fetch = vi.fn(async (input: Request | string) => {
      const request = input as Request;
      const path = new URL(request.url).pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
      if (path === "/mcp-servers") return Response.json({ data: [{ id: "srv1", name: "gmail" }] });
      if (path === "/connector-aliases") return Response.json({ data: [] });
      return Response.json({ result: { messages: [{ messageId: "m", messageText: "x".repeat(900), payload: { headers: [] } }] } });
    });
    const env = { spaceId: "space", agentId: "agent", tenantId: "tenant", platformSecret: "secret", mcpHubWorker: { fetch }, justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }), put: async () => null, delete: async () => undefined },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const tools = new ScriptToolSurface(env, findRosterWorker("coder")!.prebuilts);
    const call = (extra: string) => `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS","params":{}${extra}}'`;
    const stdout = async (commands: string) => ((await tools.run("Bash", { commands })).output as { stdout: string }).stdout;
    const looped = await stdout(`for i in 1 2; do ${call("")}; echo; done`);
    expect(looped).toContain('\\"full\\": true');
    expect(looped.length).toBeLessThan(700);
    // One call on its own answers whole.
    expect(JSON.stringify((await tools.run("Bash", { commands: call("") })).output)).toContain("x".repeat(900));
    expect(await stdout(`for i in 1; do ${call(',"full":true')}; done`)).toContain("x".repeat(900));
  });
});
