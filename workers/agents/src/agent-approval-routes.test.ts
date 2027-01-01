import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";

const secret = "approval-route-secret";

function env(active: boolean) {
  const agentFetch = vi.fn(async () => Response.json({ created: true }));
  const hitlFetch = vi.fn(async () => Response.json({ consumed: true }));
  const value = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => active ? { id: "space-a" } : null }) }) },
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: () => ({ fetch: agentFetch }) },
    HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => ({ fetch: hitlFetch }) },
  } as never;
  return { value, agentFetch, hitlFetch };
}

async function post(path: string, binding: ReturnType<typeof env>) {
  return app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": "tenant-a",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    },
    body: JSON.stringify(path.endsWith("/consume")
      ? { spaceId: "space-a", approvalId: "approval-a", agentId: "agent-a", actionKey: "invoice.create" }
      : { spaceId: "space-a", tenantId: "tenant-a", agentId: "agent-a", actionKey: "invoice.create", description: "Create invoice" }),
  }, binding.value);
}

describe("tenant suspension on external agent approvals", () => {
  it("blocks approval creation and consumption before either Durable Object is reached", async () => {
    const binding = env(false);
    const create = await post("/internal/agent-approvals", binding);
    const consume = await post("/internal/agent-approvals/consume", binding);

    expect(create.status).toBe(403);
    expect(await create.json()).toMatchObject({ error_code: "tenant_suspended" });
    expect(consume.status).toBe(403);
    expect(await consume.json()).toMatchObject({ consumed: false, reason: "tenant_suspended" });
    expect(binding.agentFetch).not.toHaveBeenCalled();
    expect(binding.hitlFetch).not.toHaveBeenCalled();
  });
});

describe("guest bot owner approvals", () => {
  function groupApprovalEnv() {
    const approval = {
      id: "approval-group-1", approver_user_id: "owner-b", session_id: "group-session",
      approval_group_thread_id: "group-thread-a", approval_guest_bot_id: "bot-b",
      status: "pending", tool_name: "connector.send", tool_input: "{}",
    };
    const spaceApproval = { id: "approval-space-1", session_id: "other-session", status: "pending", tool_name: "invoice.create", tool_input: "{}" };
    const ownBotApproval = { id: "approval-own-1", approver_user_id: "owner-b", session_id: "own-session", status: "pending", tool_name: "connector.send", tool_input: "{}" };
    const own: Array<typeof ownBotApproval> = [];
    const requests: string[] = [];
    const hitl = { fetch: vi.fn(async (input: string | Request, init?: RequestInit) => {
      const request = typeof input === "string" ? new Request(input, init) : input;
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}${url.search}`);
      if (url.pathname === "/requests/approval-group-1" && request.method === "GET") return Response.json(approval);
      if (url.pathname === "/requests/approval-space-1" && request.method === "GET") return Response.json(spaceApproval);
      if (url.pathname === "/requests/approval-group-1/approve" && request.method === "PUT") return Response.json({ approved: true });
      if (url.pathname === "/requests" && url.searchParams.get("session_id") === "inbox" && request.method === "GET") {
        return Response.json({ approvals: [approval, spaceApproval, ...own] });
      }
      return new Response(null, { status: 404 });
    }) };
    const database = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ first: async () => {
      if (sql.includes("JOIN space_members")) return values[3] === "owner-b" ? { role: "member" } : values[3] === "caller-a" ? { role: "member" } : null;
      if (sql.includes("FROM spaces")) return { id: "space-a" };
      return null;
    } }) }) };
    const spacesWorker = { fetch: vi.fn(async (request: Request) => {
      const input = await request.json() as { actor_user_id?: string; guest_bot_id?: string };
      return input.actor_user_id === "owner-b" && input.guest_bot_id === "bot-b"
        ? Response.json({ data: { group_thread_id: "group-thread-a", guest_bot_id: "bot-b", guest_owner_user_id: "owner-b" } })
        : new Response(null, { status: 404 });
    }) };
    const value = {
      PLATFORM_SECRET: secret,
      PLATFORM_DB: database,
      SPACES_WORKER: spacesWorker,
      HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => hitl },
      NAELAO_AGENT_DO: { idFromString: (value: string) => value, get: () => ({ fetch: async () => Response.json({}) }) },
    } as never;
    return { value, hitl, requests, own, ownBotApproval };
  }

  async function requestAs(path: string, method: string, userId: string, bindings: ReturnType<typeof groupApprovalEnv>) {
    return app.request(path, {
      method,
      headers: {
        "x-naelao-tenant-id": "tenant-a",
        "x-naelao-user-id": userId,
        "x-naelao-role": "product_end_user",
        "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
      },
    }, bindings.value, { waitUntil: vi.fn() } as never);
  }

  it("hides and refuses a guest approval for the caller, while permitting its active bot owner", async () => {
    const bindings = groupApprovalEnv();
    const base = "/spaces/space-a/sessions/inbox/approvals";

    const callerList = await requestAs(base, "GET", "caller-a", bindings);
    expect((await callerList.json() as { approvals: unknown[] }).approvals).toHaveLength(0);
    expect(bindings.requests[0]).toContain("viewer_user_id=caller-a");

    const callerRead = await requestAs(`${base}/approval-group-1`, "GET", "caller-a", bindings);
    expect(callerRead.status).toBe(404);
    const callerDecision = await requestAs(`${base}/approval-group-1/approve`, "PUT", "caller-a", bindings);
    expect(callerDecision.status).toBe(403);

    const ownerList = await requestAs(base, "GET", "owner-b", bindings);
    expect((await ownerList.json() as { approvals: Array<{ id: string }> }).approvals.map((row) => row.id)).toEqual(["approval-group-1"]);
    expect((await requestAs(`${base}/approval-space-1`, "GET", "owner-b", bindings)).status).toBe(404);
    expect((await requestAs(`${base}/approval-space-1/approve`, "PUT", "owner-b", bindings)).status).toBe(403);
    const ownerRead = await requestAs(`${base}/approval-group-1`, "GET", "owner-b", bindings);
    expect(ownerRead.status).toBe(200);
    const ownerDecision = await requestAs(`${base}/approval-group-1/approve`, "PUT", "owner-b", bindings);
    expect(ownerDecision.status).toBe(200);
    expect(bindings.hitl.fetch).toHaveBeenCalledWith("http://do/requests/approval-group-1/approve", expect.objectContaining({ method: "PUT" }));
  });

  it("shows a member their own bot's approval, and no one else's", async () => {
    const bindings = groupApprovalEnv();
    bindings.own.push(bindings.ownBotApproval);
    const ids = async (user: string) => ((await (await requestAs("/spaces/space-a/sessions/inbox/approvals", "GET", user, bindings)).json()) as { approvals: Array<{ id: string }> }).approvals.map((row) => row.id);
    expect(await ids("owner-b")).toContain("approval-own-1");
    expect(await ids("caller-a")).toEqual([]);
  });

  it("hides and refuses the owner decision when the guest bot has been removed from its group", async () => {
    const bindings = groupApprovalEnv();
    (bindings.value as { SPACES_WORKER: { fetch: ReturnType<typeof vi.fn> } }).SPACES_WORKER.fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const base = "/spaces/space-a/sessions/inbox/approvals";
    expect((await requestAs(base, "GET", "owner-b", bindings)).status).toBe(200);
    expect((await requestAs(`${base}/approval-group-1`, "GET", "owner-b", bindings)).status).toBe(404);
    expect((await requestAs(`${base}/approval-group-1/approve`, "PUT", "owner-b", bindings)).status).toBe(403);
    expect(bindings.hitl.fetch).not.toHaveBeenCalledWith("http://do/requests/approval-group-1/approve", expect.objectContaining({ method: "PUT" }));
  });
});

describe("the sharer of an account", () => {
  const row = { id: "a1", account_owner_user_id: "sharer", session_id: "private-chat", run_id: "run-9", status: "pending", tool_name: "mcp.call",
    tool_input: JSON.stringify({ server: "gmail", tool: "GMAIL_SEND_EMAIL" }), action_description: "words from the private chat" };
  function sharedEnv(stillShared = true) {
    const hitl = { fetch: vi.fn(async (input: string | Request, init?: RequestInit) => {
      const request = typeof input === "string" ? new Request(input, init) : input;
      const path = new URL(request.url).pathname;
      if (path === "/requests" && request.method === "GET") return Response.json({ approvals: [row] });
      if (path === "/requests/a1") return Response.json(row);
      return Response.json({ id: "a1", status: "approved" });
    }) };
    const database = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ run: async () => ({}), first: async () => {
      if (sql.includes("JOIN space_members")) return values[3] === "sharer" || values[3] === "other" ? { role: "member" } : null;
      if (sql.includes("SELECT connected_by")) return stillShared ? { connected_by: "sharer" } : null;
      if (sql.includes("FROM spaces")) return { id: "space-a" };
      return null;
    } }) }) };
    return { PLATFORM_SECRET: secret, PLATFORM_DB: database, SPACES_WORKER: { fetch: async () => new Response(null, { status: 404 }) },
      HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => hitl } } as never;
  }
  const call = async (value: never, user: string, path: string, method = "GET") => app.request(`/spaces/space-a/sessions/inbox/approvals${path}`, {
    method, headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": user, "x-naelao-role": "product_end_user",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
  }, value, { waitUntil: () => undefined, passThroughOnException: () => undefined } as never);

  it("sees the send and nothing of the chat", async () => {
    for (const path of ["", "/a1"]) {
      const response = await call(sharedEnv(), "sharer", path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain("GMAIL_SEND_EMAIL");
      expect(text).not.toMatch(/private|run-9/);
    }
    expect((await (await call(sharedEnv(), "other", "")).json<{ approvals: unknown[] }>()).approvals).toEqual([]);
  });

  it("decides it, only while the account is still theirs and shared", async () => {
    expect((await call(sharedEnv(), "sharer", "/a1/approve", "PUT")).status).toBe(200);
    expect((await call(sharedEnv(false), "sharer", "/a1/approve", "PUT")).status).toBe(403);
    expect((await call(sharedEnv(), "other", "/a1/reject", "PUT")).status).toBe(403);
  });
});
