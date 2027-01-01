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
