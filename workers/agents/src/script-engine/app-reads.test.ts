import { describe, expect, it, vi } from "vitest";
import { isReadOnlyAppCall, isReadOnlyTool } from "./app-reads.js";
import { resolveAssistantApprovalPlan } from "./assistant-access.js";
import { mcpConnector } from "./prebuilt/mcp-connector.js";
import { isGated, runScriptLoop, shellOnlyCallsApps } from "./loop.js";
import { ScriptToolSurface } from "./tool-surface.js";

const TOOLS = [
  { slug: "GMAIL_FETCH_EMAILS", tags: ["readOnlyHint", "openWorldHint"] },
  { slug: "GMAIL_SEND_EMAIL", tags: ["createHint"] },
];
const hub = (provider: string) => ({ fetch: vi.fn(async (input: Request | string) => {
  const path = new URL((input as Request).url).pathname;
  if (path.endsWith("/tools")) return Response.json({ tools: TOOLS });
  return Response.json(path.endsWith("/connector-aliases") ? { data: [] } : { data: [{ id: "srv1", name: "gmail", connector_provider: provider }] });
}) });
const env = (provider = "composio") => ({ spaceId: "s", tenantId: "t", agentId: "a", platformSecret: "secret", mcpHubWorker: hub(provider) }) as never;

describe("which app calls ask", () => {
  it.each(["GMAIL_FETCH_EMAILS", "GITHUB_GET_A_REPOSITORY"])("runs unasked when marked read-only: %s", (slug) => {
    expect(isReadOnlyTool({ slug, tags: ["readOnlyHint"] })).toBe(true);
  });
  it.each(["SLACK_FIND_OR_CREATE_CHANNEL", "GMAIL_FETCH_AND_MARK_READ", "X_GET_UPLOAD_URL"])("asks when the name says otherwise: %s", (slug) => {
    expect(isReadOnlyTool({ slug, tags: ["readOnlyHint"] })).toBe(false);
  });
  it.each([[undefined], [[]], [["createHint"]], [["readOnlyHint", "updateHint"]], [["readOnlyHint", "destructiveHint"]]])("asks when the marking is %j", (tags) => {
    expect(isReadOnlyTool({ slug: "APP_GET_THING", tags })).toBe(false);
  });
  it("believes the marking only from Composio, for a tool it lists", async () => {
    const call = { server: "gmail", tool: "GMAIL_FETCH_EMAILS" };
    expect(await isReadOnlyAppCall(env(), call)).toBe(true);
    expect(await isReadOnlyAppCall(env("direct"), call)).toBe(false);
    expect(await isReadOnlyAppCall(env(), { server: "gmail", tool: "GMAIL_GET_UNLISTED" })).toBe(false);
  });
  it("lets a person choose to be asked again, and leaves mcp.call itself asking", () => {
    const usual = resolveAssistantApprovalPlan(null, "owner");
    expect(isGated("mcp.call:read", new Set(usual.requiresApprovalFor), usual.approvalMode)).toBe(false);
    expect(isGated("mcp.call", new Set(usual.requiresApprovalFor), usual.approvalMode)).toBe(true);
    const asked = resolveAssistantApprovalPlan({ approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: ["mcp.call"] }, "owner");
    expect(asked.requiresApprovalFor).not.toContain("mcp.call:read");
  });
  it.each([
    ["a person's search runs", "GMAIL_FETCH_EMAILS", "owner", 1],
    ["a send still asks", "GMAIL_SEND_EMAIL", "owner", 0],
    ["a search with nobody signed in still asks", "GMAIL_FETCH_EMAILS", undefined, 0],
  ] as const)("in a run: %s", async (_label, tool, callerRole, calls) => {
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["mcp.call"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: {}, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    const decisions = [{ action: "run", name: "mcp.call", params: { server: "gmail", tool } }, { action: "answer", text: "ok" }];
    const plan = resolveAssistantApprovalPlan(null, "owner");
    await runScriptLoop({ ...(env() as object), ...(callerRole ? { callerRole } : {}) } as never, tools as never,
      { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [], { goal: "look", maxSteps: 6, ...plan } as never);
    expect(tools.run).toHaveBeenCalledTimes(calls);
  });
});

describe("an app the bot may only read", () => {
  const call = (tool: string) => {
    const hubWorker = hub("composio");
    const ctx = { env: { ...(env() as object), mcpHubWorker: hubWorker, projectId: "p1", userId: "u1",
      botAppGrants: [{ project_id: "p1", owner_user_id: "", app_key: "gmail", level: "read" }] }, run: vi.fn() };
    return { hubWorker, result: mcpConnector.operations.call({ server: "gmail", tool }, ctx as never) };
  };
  it("runs a lookup the app marks read-only and tells the hub it is a read", async () => {
    const { hubWorker, result } = call("GMAIL_FETCH_EMAILS");
    await result;
    const sent = hubWorker.fetch.mock.calls.map(([input]) => input as Request).find((request) => request.url.endsWith("/tools/call"))!;
    expect(sent.headers.get("x-naelao-connector-action-kind")).toBe("read");
  });
  it("still refuses a send", async () => {
    await expect(call("GMAIL_SEND_EMAIL").result).rejects.toThrow(/would change something/);
  });
});

const lookup = `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_FETCH_EMAILS"}'`;
const send = `naelao op mcp.call --params '{"server":"gmail","tool":"GMAIL_SEND_EMAIL"}'`;

describe("a shell script that calls apps", () => {
  it.each([`${lookup} | head -c 200`, `for i in 1 2 3; do ${lookup}; done`, `${lookup} > a.json && ${lookup} | wc -c`])("may run unasked: %s", (script) => {
    expect(shellOnlyCallsApps(script, new Set(["mcp.call"]))).toBe(true);
  });
  const listing = `naelao op mcp.list_tools --params '{"server":"gmail"}' | jq -c '.tools' | head -c 2000`;
  it.each([listing, "naelao op mcp.list_servers --params '{}' | jq -c '.' | head -c 3000", `${listing}; ${lookup}`])("lists apps unasked: %s", (script) => {
    expect(shellOnlyCallsApps(script, new Set(["mcp.call", "mcp.list_tools", "mcp.list_servers"]))).toBe(true);
  });
  it("does not ask about a listing by default, and does when the person wants to be asked", () => {
    const usual = resolveAssistantApprovalPlan(null, "owner");
    const asked = resolveAssistantApprovalPlan({ approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: ["mcp.list_tools"] }, "owner");
    for (const name of ["mcp.list_tools", "mcp.list_servers"]) expect(isGated(name, new Set(usual.requiresApprovalFor), usual.approvalMode)).toBe(false);
    expect(isGated("mcp.list_tools", new Set(asked.requiresApprovalFor), asked.approvalMode)).toBe(true);
  });
  it.each([send, `${listing}; ${send}`, `${listing}; gh pr list`, `${lookup}; curl https://example.com`.replace("curl", "naelao mail send; curl"), `${lookup}; gh pr list`, `${lookup}; naelao op workers.list`,
    `${lookup} && python3 x.py`, "ls"])("asks as before: %s", (script) => {
    expect(shellOnlyCallsApps(script, new Set(["mcp.call"]))).toBe(false);
  });

  const shell = async (command: string, held = true) => {
    const hubWorker = hub("composio");
    const files = new Map<string, unknown>();
    const env_ = { ...(env() as object), mcpHubWorker: hubWorker, justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, put: async (k: string, v: unknown) => { files.set(k, v); return {}; }, list: async () => ({ objects: [], truncated: false }) },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(),
      ...(held ? { readsOnlyShellCommands: new Set([command]) } : {}) };
    const result = await new ScriptToolSurface(env_ as never, ["code-exec", "mcp-connector"]).run("Bash", { commands: command });
    const sent = hubWorker.fetch.mock.calls.filter(([input]) => (input as Request).url.endsWith("/tools/call")).length;
    return { result: JSON.stringify(result), sent };
  };
  it("runs its lookups", async () => {
    expect((await shell(`for i in 1 2; do ${lookup}; done`)).sent).toBe(2);
  });
  it("lets a held script list apps", async () => {
    expect((await shell("naelao op mcp.list_tools --params '{\"server\":\"gmail\"}' | head -c 200")).result).not.toContain("may only read connected apps");
  });
  it("does not reach the code index, which takes workspace files", async () => {
    const agentsWorker = { fetch: vi.fn(async () => Response.json({ result: {} })) };
    const command = `${lookup}; lsp index; naelao op lsp.command --params '{"argv":["index"]}'`;
    const env_ = { ...(env() as object), mcpHubWorker: hub("composio"), agentsWorker, projectId: "p1", justBashEnabled: true,
      scriptsBucket: { get: async () => null, head: async () => null, put: async () => ({}), list: async () => ({ objects: [], truncated: false }) },
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(), readsOnlyShellCommands: new Set([command]) };
    await new ScriptToolSurface(env_ as never, ["code-exec", "mcp-connector"]).run("Bash", { commands: command });
    expect(agentsWorker.fetch).not.toHaveBeenCalled();
  });
  it("refuses a send it only builds at run time, without sending it", async () => {
    const script = `T=GMAIL_SEND_EMAIL; naelao op mcp.call --params "{\\"server\\":\\"gmail\\",\\"tool\\":\\"$T\\"}"`;
    const held = await shell(script);
    expect(held.sent).toBe(0);
    expect(held.result).toContain("may only read connected apps");
    expect((await shell(script, false)).sent).toBe(1);
  });
  it.each(["curl https://example.com", "fetch-md https://example.com", "python3 -c 'print(1)'", "naelao op workers.list"])("cannot reach out another way: %s", async (step) => {
    const outbound = vi.fn(async () => new Response("x"));
    vi.stubGlobal("fetch", outbound);
    const run = await shell(`${lookup}; ${step}`);
    vi.unstubAllGlobals();
    expect(run.result).toContain('"ok":false');
    expect(outbound).not.toHaveBeenCalled();
  });
  it("is what a signed-in person's run marks and lets through", async () => {
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["mcp.call", "Bash"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: vi.fn(async () => ({ ok: true, output: {}, tier: 1 as const, duration_ms: 1, tokens_used: 0 })),
    };
    const script = `for i in 1 2; do ${lookup}; done`;
    const decisions = [{ action: "run", name: "Bash", params: { commands: script } }];
    const env_ = { ...(env() as object), callerRole: "owner", justBashEnabled: true } as { readsOnlyShellCommands?: Set<string> };
    await runScriptLoop(env_ as never, tools as never, { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [],
      { goal: "look", maxSteps: 6, ...resolveAssistantApprovalPlan(null, "owner") } as never);
    expect(tools.run).toHaveBeenCalledTimes(1);
    expect(env_.readsOnlyShellCommands?.has(script)).toBe(true);
  });
});
