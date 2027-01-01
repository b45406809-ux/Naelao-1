// D07 / spec addendum 2026-12-20 (browser approval and delegated-worker resume).
// Drives the real buildScriptEngineEnv gateway (HITL filing path) with a stubbed HITLApprovalDO.
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

type Recorded = { method: string; path: string; body: Record<string, unknown> | undefined };

function hitlStub(postStatus: number, postBody: unknown, record: Recorded[]) {
  return {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (request: Request) => {
        const url = new URL(request.url);
        const body = request.method === "POST" ? await request.clone().json() as Record<string, unknown> : undefined;
        record.push({ method: request.method, path: url.pathname, body });
        if (url.pathname === "/requests" && request.method === "POST") {
          return Response.json(postBody, { status: postStatus });
        }
        return Response.json({ status: "pending" });
      },
    }),
  };
}

function buildGateway(instance: NaelaoAgentDO) {
  return (instance as unknown as {
    buildScriptEngineEnv(spaceId: string, agentId: string, tenantId: string, userId?: string, projectId?: string,
      commitContext?: { goal: string; taskId: string; threadId: string }, airGappedOnly?: boolean): Promise<{
      hitlGateway?: { requestApproval(params: Record<string, unknown>): Promise<Record<string, unknown>> };
    } | null>;
  }).buildScriptEngineEnv.bind(instance);
}

const browserCall = {
  runId: "worker-run-1", sessionId: "parent-chat", actionName: "browser.navigate",
  actionInput: { url: "https://example.com" },
  description: "The agent wants to run 'browser.navigate'. Review the parameters and approve or reject.",
  inlineWaitMs: 0,
};

describe("D07 worker approval filing", () => {
  it("files a valid worker browser action under the parent chat, resumable by the worker DO", async () => {
    const record: Recorded[] = [];
    const instance = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "worker-do" }, waitUntil: () => undefined } as never, {
      PLATFORM_SECRET: "secret", SCRIPTS_R2: {}, HITL_APPROVAL_DO: hitlStub(201, { approval_id: "appr-1", expires_at: "2026-12-22T00:00:00Z" }, record),
    } as never);
    const env = await buildGateway(instance)("space", "agent", "tenant", "member", "project", { goal: "g", taskId: "t", threadId: "parent-chat" });
    const outcome = await env!.hitlGateway!.requestApproval(browserCall);
    const post = record.find(r => r.method === "POST")!;
    expect(post.body).toMatchObject({ run_id: "worker-run-1", session_id: "parent-chat", tool_name: "browser.navigate",
      tool_input: { url: "https://example.com" }, resume_do_id: "worker-do" });
    expect(outcome).toMatchObject({ approvalId: "appr-1", pending: true });
  });

  it("does not report a pending approval when the approval could not be filed", async () => {
    const record: Recorded[] = [];
    const instance = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "worker-do" }, waitUntil: () => undefined } as never, {
      PLATFORM_SECRET: "secret", SCRIPTS_R2: {}, HITL_APPROVAL_DO: hitlStub(400, { error: "invalid_request" }, record),
    } as never);
    const env = await buildGateway(instance)("space", "agent", "tenant", "member", "project", { goal: "g", taskId: "t", threadId: "parent-chat" });
    const outcome = await env!.hitlGateway!.requestApproval(browserCall);
    // Expected: a refused filing is a refusal with a reason, never a pending approval without an id.
    // Currently: approvalId is undefined and pending is true, so the worker suspends with nothing in Approvals.
    expect(outcome.pending).toBeFalsy();
    expect(outcome.approved).toBe(false);
    expect(String(outcome.reason ?? "")).toMatch(/approval/i);
  });
});

describe("a bot made for one member", () => {
  const filed = async (closed: Response) => {
    const record: Recorded[] = [];
    const instance = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "do" }, waitUntil: () => undefined } as never, {
      PLATFORM_SECRET: "secret", SCRIPTS_R2: {}, HITL_APPROVAL_DO: hitlStub(201, { approval_id: "appr-1" }, record),
      SPACES_WORKER: { fetch: async (request: Request) => new URL(request.url).pathname.endsWith("/closed") ? closed.clone() : new Response(null, { status: 404 }) },
    } as never);
    const env = await buildGateway(instance)("space", "agent", "tenant", "member", "project", { goal: "g", taskId: "t", threadId: "parent-chat" });
    const outcome = await env!.hitlGateway!.requestApproval(browserCall);
    return { outcome, post: record.find((item) => item.method === "POST") };
  };

  it("records its owner on a request, so no admin sees it", async () => {
    expect((await filed(Response.json({ closed: true }))).post!.body).toMatchObject({ approver_user_id: "member" });
    expect((await filed(Response.json({ closed: false }))).post!.body).not.toHaveProperty("approver_user_id");
  });

  it("files nothing when it cannot be checked", async () => {
    const { outcome, post } = await filed(new Response(null, { status: 503 }));
    expect(post).toBeUndefined();
    expect(outcome).toMatchObject({ approved: false });
  });
});

describe("a private chat's approval", () => {
  const mine = { thread_tier: "tier_4_scratchpad", created_by: "member" };
  const send = { ...browserCall, actionName: "mcp.call", actionInput: { server: "gmail", tool: "GMAIL_SEND_EMAIL" } };
  const filed = async (threads: Array<Record<string, unknown>>, connections: Array<Record<string, unknown>> = [], params: Record<string, unknown> = send) => {
    const record: Recorded[] = [];
    const instance = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "do" }, waitUntil: () => undefined } as never, {
      PLATFORM_SECRET: "secret", SCRIPTS_R2: {}, HITL_APPROVAL_DO: hitlStub(201, { approval_id: "appr-1" }, record),
      PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ all: async () => ({ results: sql.includes("FROM mcp_servers WHERE space_id") ? connections : [] }), first: async () => null, run: async () => ({}) }) }) },
      SPACES_WORKER: { fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        return path.endsWith("/threads") ? Response.json({ data: threads }) : path.endsWith("/closed") ? Response.json({ closed: false }) : new Response(null, { status: 404 });
      } },
    } as never);
    const env = await buildGateway(instance)("space", "agent", "tenant", "member", "project", { goal: "g", taskId: "t", threadId: "parent-chat" });
    await env!.hitlGateway!.requestApproval(params);
    return record.find((item) => item.method === "POST")!.body!;
  };
  const account = (name: string, connected_by: string, shared: number) => ({ id: `id-${name}`, name, app: "gmail", connected_by, shared });

  it("belongs to its person", async () => {
    expect(await filed([mine])).toMatchObject({ approver_user_id: "member" });
    expect(await filed([mine], [account("gmail", "member", 0), account("gmail-2", "boss", 1)])).toMatchObject({ approver_user_id: "member" });
  });

  it("stays with the admins in a chat others see, or a session with no chat", async () => {
    expect(await filed([{ ...mine, thread_tier: "tier_2_task" }])).not.toHaveProperty("approver_user_id");
    expect(await filed([])).not.toHaveProperty("approver_user_id");
  });

  it("stays with the sharer or an admin when it may use a business account", async () => {
    expect(await filed([mine], [account("gmail", "boss", 1)])).not.toHaveProperty("approver_user_id");
    expect(await filed([mine], [account("gmail-2", "boss", 1), account("gmail", "member", 0)],
      { ...send, actionName: "Bash.platform_commands", actionInput: { commands: "mcp.call --server gmail-2 --tool send" } })).not.toHaveProperty("approver_user_id");
  });
});

describe("a send from someone else's shared account", () => {
  it("names its sharer on a direct app call only", async () => {
    const filed = async (actionName: string, actionInput: Record<string, unknown>) => {
      const record: Recorded[] = [];
      const instance = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "do" }, waitUntil: () => undefined } as never, {
        PLATFORM_SECRET: "secret", SCRIPTS_R2: {}, HITL_APPROVAL_DO: hitlStub(201, { approval_id: "appr-1" }, record),
        PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ all: async () => ({ results: [] }), run: async () => ({}),
          first: async () => sql.includes("SELECT connected_by") ? { connected_by: "boss" } : null }) }) },
      } as never);
      const env = await buildGateway(instance)("space", "agent", "tenant", "member", "project", { goal: "g", taskId: "t", threadId: "parent-chat" });
      await env!.hitlGateway!.requestApproval({ ...browserCall, actionName, actionInput });
      return record.find((item) => item.method === "POST")!.body!;
    };
    expect(await filed("mcp.call", { server: "gmail", tool: "GMAIL_SEND_EMAIL" })).toMatchObject({ account_owner_user_id: "boss" });
    expect(await filed("Bash.platform_commands", { commands: "naelao op mcp.call --server gmail" })).not.toHaveProperty("account_owner_user_id");
  });
});
