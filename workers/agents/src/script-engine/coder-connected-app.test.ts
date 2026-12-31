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
});
