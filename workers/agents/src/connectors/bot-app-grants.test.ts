import { describe, expect, it, vi } from "vitest";
import { connectorActionKind, botAppDecision, isAppOfferedToBot, loadBotAppGrantsForRun } from "./bot-app-grants.js";
import { mcpConnector } from "../script-engine/prebuilt/mcp-connector.js";
import { appGrantApprovalReason, runScriptLoop } from "../script-engine/loop.js";

type Row = { app_key: string; project_id: string; owner_user_id: string; level: string };
const row = (app: string, level: string, project = "bot-a", owner = ""): Row => ({ app_key: app, project_id: project, owner_user_id: owner, level });

/** A fake MCP hub: two connected apps (whop, notion), one alias, and a record of tool calls. */
function fakeHub() {
  const calls: Array<{ path: string; headers: Headers; body: unknown }> = [];
  const fetch = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname.replace(/^\/v1\/spaces\/[^/]+/, "");
    if (path === "/connector-aliases") return Response.json({ data: [{ alias: "shop", server_id: "srv-whop" }] });
    if (path === "/mcp-servers") return Response.json({ data: [{ id: "srv-whop", name: "whop", url: "" }, { id: "srv-notion", name: "notion", url: "" }] });
    calls.push({ path, headers: request.headers, body: await request.json().catch(() => null) });
    return Response.json({ result: { ok: true } });
  });
  return { worker: { fetch } as unknown as Fetcher, calls };
}

function ctx(grants: Row[], extra: Record<string, unknown> = {}) {
  const hub = fakeHub();
  const env = { tenantId: "tenant-a", spaceId: "space-a", projectId: "bot-a", userId: "user-1", agentId: "agent-1",
    platformSecret: "secret", mcpHubWorker: hub.worker, botAppGrants: grants, ...extra };
  return { hub, env, ctx: { env, run: async () => { throw new Error("no nested runs"); } } as never };
}

describe("connector action metadata", () => {
  it("uses the catalogue's declared kind and treats anything unknown as a write", () => {
    expect(connectorActionKind("whop", "list_memberships")).toBe("read");
    expect(connectorActionKind("whop", "send_message")).toBe("write");
    expect(connectorActionKind("whop", "post_announcement")).toBe("write");
    expect(connectorActionKind("whop", "not_declared")).toBe("write");
    expect(connectorActionKind("some_directory_app", "LIST_THINGS")).toBe("write");
  });

  it("resolves defaults and per-bot levels from loaded rows", () => {
    const env = { projectId: "bot-a", userId: "user-1", botAppGrants: [row("whop", "read"), row("notion", "no_access", "bot-b")] };
    expect(botAppDecision(env, "whop", "list_memberships")).toBe("allow");
    expect(botAppDecision(env, "whop", "send_message")).toBe("deny");
    expect(botAppDecision(env, "notion", "anything")).toBe("allow");
    expect(isAppOfferedToBot({ ...env, projectId: "bot-b" }, "notion")).toBe(false);
    expect(botAppDecision({ projectId: "bot-a" }, "whop", "send_message")).toBe("allow");
  });

  it("loads only this tenant, Space and bot's rows, and never throws", async () => {
    const bind = vi.fn(() => ({ all: async () => ({ results: [row("whop", "read")] }) }));
    const db = { prepare: vi.fn(() => ({ bind })) } as unknown as D1Database;
    await expect(loadBotAppGrantsForRun(db, { tenantId: "t", spaceId: "s", projectId: "bot-a", userId: "u" })).resolves.toHaveLength(1);
    expect(bind).toHaveBeenCalledWith("t", "s", "bot-a", "u");
    await expect(loadBotAppGrantsForRun(db, { tenantId: "t", spaceId: "s" })).resolves.toEqual([]);
    const broken = { prepare: () => { throw new Error("down"); } } as unknown as D1Database;
    await expect(loadBotAppGrantsForRun(broken, { tenantId: "t", spaceId: "s", projectId: "bot-a" })).resolves.toEqual([]);
  });
});

describe("mcp-connector enforcement", () => {
  it("behaves exactly as before with no rows", async () => {
    const t = ctx([]);
    const listed = await mcpConnector.operations.list_servers!({}, t.ctx) as { servers: unknown[] };
    expect(listed.servers).toHaveLength(2);
    await mcpConnector.operations.call!({ server: "whop", tool: "send_message", params: {} }, t.ctx);
    expect(t.hub.calls).toHaveLength(1);
    expect(t.hub.calls[0]!.headers.get("x-naelao-connector-action-kind")).toBe("write");
    expect(t.hub.calls[0]!.headers.get("x-naelao-app-grant-approved")).toBeNull();
  });

  it("does not offer or execute an app the bot has no access to", async () => {
    const t = ctx([row("whop", "no_access")]);
    const listed = await mcpConnector.operations.list_servers!({}, t.ctx) as { servers: Array<{ name: string }> };
    expect(listed.servers.map((s) => s.name)).toEqual(["notion"]);
    await expect(mcpConnector.operations.list_tools!({ server: "whop" }, t.ctx)).rejects.toThrow(/no access/);
    await expect(mcpConnector.operations.call!({ server: "shop", tool: "list_memberships" }, t.ctx)).rejects.toThrow(/no access/);
    expect(t.hub.calls).toHaveLength(0);
  });

  it("lets a read bot read and blocks writes before the hub", async () => {
    const t = ctx([row("whop", "read")]);
    await expect(mcpConnector.operations.call!({ server: "whop", tool: "send_message", params: {} }, t.ctx)).rejects.toThrow(/only read/);
    await expect(mcpConnector.operations.call!({ server: "whop", tool: "post_announcement", params: {} }, t.ctx)).rejects.toThrow(/only read/);
    expect(t.hub.calls).toHaveLength(0);
    await mcpConnector.operations.call!({ server: "whop", tool: "list_memberships", params: {} }, t.ctx);
    expect(t.hub.calls[0]!.headers.get("x-naelao-connector-action-kind")).toBe("read");
  });

  it("requires one-use approval evidence for an asks_first bot", async () => {
    const t = ctx([row("whop", "asks_first")]);
    await expect(mcpConnector.operations.call!({ server: "whop", tool: "send_message" }, t.ctx)).rejects.toThrow(/must ask/);
    const consume = vi.fn(() => true);
    (t.env as Record<string, unknown>).consumeAppGrantApproval = consume;
    const args = { server: "whop", tool: "send_message" };
    await mcpConnector.operations.call!(args, t.ctx);
    expect(consume).toHaveBeenCalledWith("mcp.call", args);
    expect(t.hub.calls[0]!.headers.get("x-naelao-app-grant-approved")).toBe("1");
  });
});

describe("asks_first through the loop's approval flow", () => {
  const loopTools = () => ({
    find: vi.fn(async () => []),
    availableOperations: () => [],
    disclosureGroups: () => [],
    activeCatalog: async () => [],
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: vi.fn(async () => ({ ok: true, output: {}, tier: 1, duration_ms: 1, tokens_used: 0 })),
  });
  const decideCall = () => vi.fn()
    .mockResolvedValueOnce({ action: "run", name: "mcp.call", params: { server: "shop", tool: "list_memberships" } })
    .mockResolvedValue({ action: "answer", text: "done" });

  it("names the app only when an asks_first grant applies", async () => {
    expect(await appGrantApprovalReason(ctx([row("whop", "asks_first")]).env as never, "mcp.call", { server: "shop", tool: "x" })).toMatch(/ask before using whop/);
    expect(await appGrantApprovalReason(ctx([row("notion", "asks_first")]).env as never, "mcp.call", { server: "shop", tool: "x" })).toBeUndefined();
    expect(await appGrantApprovalReason(ctx([]).env as never, "mcp.call", { server: "shop", tool: "x" })).toBeUndefined();
    expect(await appGrantApprovalReason(ctx([row("whop", "asks_first")]).env as never, "Read", { server: "whop" })).toBeUndefined();
  });

  it("suspends for approval instead of running, even though the policy does not gate mcp.call", async () => {
    const { env } = ctx([row("whop", "asks_first")]);
    const requestApproval = vi.fn(async () => ({ approved: false, pending: true, approvalId: "approval-1" }));
    const tools = loopTools();
    const result = await runScriptLoop({ ...env, hitlGateway: { requestApproval } } as never, tools as never, { decide: decideCall() } as never, [],
      { goal: "list members", maxSteps: 3, sessionId: "s1" } as never);
    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({ actionName: "mcp.call", description: expect.stringContaining("whop") }));
    expect(tools.run).not.toHaveBeenCalled();
    // Parked for the person (as a suspended or deferred approval), never executed.
    expect(JSON.stringify([result.pending_approval, result.deferred_approvals])).toContain("approval-1");
  });

  it("runs once approved, with evidence bound to the exact call", async () => {
    const { env } = ctx([row("whop", "asks_first")]);
    const tools = loopTools();
    let evidence: ((op: string, p: Record<string, unknown>) => boolean) | undefined;
    tools.run.mockImplementation(async () => {
      evidence = (env as Record<string, unknown>).consumeAppGrantApproval as typeof evidence;
      return { ok: true, output: {}, tier: 1, duration_ms: 1, tokens_used: 0 };
    });
    const loopEnv = { ...env, hitlGateway: { requestApproval: vi.fn(async () => ({ approved: true, approvalId: "approval-2" })) } };
    await runScriptLoop(loopEnv as never, tools as never, { decide: decideCall() } as never, [], { goal: "list", maxSteps: 3 } as never);
    expect(tools.run).toHaveBeenCalledWith("mcp.call", { server: "shop", tool: "list_memberships" });
    evidence = (loopEnv as Record<string, unknown>).consumeAppGrantApproval as typeof evidence ?? evidence;
    expect(evidence?.("mcp.call", { server: "shop", tool: "other" })).toBe(false);
    expect(evidence?.("mcp.call", { server: "shop", tool: "list_memberships" })).toBe(true);
    expect(evidence?.("mcp.call", { server: "shop", tool: "list_memberships" })).toBe(false);
  });

  it("does not ask when the bot has no asks_first grant", async () => {
    const { env } = ctx([]);
    const requestApproval = vi.fn();
    const tools = loopTools();
    await runScriptLoop({ ...env, hitlGateway: { requestApproval } } as never, tools as never, { decide: decideCall() } as never, [], { goal: "list", maxSteps: 3 } as never);
    expect(requestApproval).not.toHaveBeenCalled();
    expect(tools.run).toHaveBeenCalledOnce();
  });
});
