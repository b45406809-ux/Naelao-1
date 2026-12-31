import { describe, expect, it, vi } from "vitest";
import { isComposioRead, isReadOnlyAppCall } from "./app-reads.js";
import { resolveAssistantApprovalPlan } from "./assistant-access.js";
import { isGated, runScriptLoop } from "./loop.js";

const hub = (provider: string) => ({ fetch: vi.fn(async (input: Request | string) => {
  const path = new URL((input as Request).url).pathname;
  return Response.json(path.endsWith("/connector-aliases") ? { data: [] } : { data: [{ id: "srv1", name: "gmail", connector_provider: provider }] });
}) });
const env = (provider = "composio") => ({ spaceId: "s", tenantId: "t", agentId: "a", platformSecret: "secret", mcpHubWorker: hub(provider) }) as never;

describe("which app calls ask", () => {
  it.each(["GMAIL_FETCH_EMAILS", "GMAIL_LIST_THREADS", "GMAIL_SEARCH_PEOPLE", "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", "GITHUB_GET_A_REPOSITORY"])("reads: %s", (slug) => {
    expect(isComposioRead(slug)).toBe(true);
  });
  it.each(["GMAIL_SEND_EMAIL", "GMAIL_DELETE_MESSAGE", "GMAIL_CREATE_EMAIL_DRAFT", "SLACK_FIND_OR_CREATE_CHANNEL", "TRELLO_CLOSE_LIST",
    "X_GET_UPLOAD_URL", "NOTION_QUERY_AND_UPDATE", "get_thing", "GMAIL_REPLY_TO_THREAD"])("asks: %s", (slug) => {
    expect(isComposioRead(slug)).toBe(false);
  });
  it("believes a name only from Composio", async () => {
    const call = { server: "gmail", tool: "GMAIL_FETCH_EMAILS" };
    expect(await isReadOnlyAppCall(env(), call)).toBe(true);
    expect(await isReadOnlyAppCall(env("direct"), call)).toBe(false);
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
