import { describe, expect, it, vi } from "vitest";
import { isReadOnlyAppCall, isReadOnlyTool } from "./app-reads.js";
import { resolveAssistantApprovalPlan } from "./assistant-access.js";
import { mcpConnector } from "./prebuilt/mcp-connector.js";
import { isGated, runScriptLoop } from "./loop.js";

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
