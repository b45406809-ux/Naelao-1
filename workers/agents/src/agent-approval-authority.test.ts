// D14.M2.2 approval authority (spec lines 5504-5508): the approver of a bot action is the bot
// owner. A Space owner/admin may approve only actions in chats they can read (group or customer
// chats) and never a private chat's action. The approve URL's sessionId must equal the row's
// session_id. Written before the fix: T0-1, T0-2 and T0-3 must fail on the unfixed code.
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";

const secret = "approval-authority-secret";
const APPROVE = "http://do/requests/approval-private-1/approve";

function privateApprovalEnv(opts: { recordedOwner?: boolean } = {}) {
  const recordedOwner = opts.recordedOwner ?? true;
  // A private-chat action: no group thread, no guest bot. Its bot owner is owner-b.
  const approval = {
    id: "approval-private-1", ...(recordedOwner ? { approver_user_id: "owner-b" } : {}), session_id: "private-session",
    status: "pending", tool_name: "invoice.create", tool_input: "{\"amount\":12}",
  };
  const hitl = { fetch: vi.fn(async (input: string | Request, init?: RequestInit) => {
    const request = typeof input === "string" ? new Request(input, init) : input;
    const url = new URL(request.url);
    if (url.pathname === "/requests/approval-private-1" && request.method === "GET") return Response.json(approval);
    if (url.pathname === "/requests/approval-private-1/approve" && request.method === "PUT") return Response.json({ approved: true });
    return new Response(null, { status: 404 });
  }) };
  // Space role (product path) and organisation role (owner/admin path) per user.
  const spaceRoles: Record<string, string> = { "owner-b": "member", "admin-c": "admin", "caller-a": "member" };
  const orgRoles: Record<string, string> = { "owner-b": "member", "admin-c": "admin", "caller-a": "member" };
  const audited: unknown[][] = [];
  const database = { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ run: async () => {
    if (sql.includes("INSERT INTO audit_log")) audited.push(values);
    return { success: true };
  }, first: async () => {
    if (sql.includes("JOIN space_members")) {
      const role = spaceRoles[String(values[3])];
      return role ? { role } : null;
    }
    if (sql.includes("FROM org_members")) {
      const role = orgRoles[String(values[1])];
      return role ? { role } : null;
    }
    if (sql.includes("FROM spaces")) return { id: "space-a" };
    return null;
  } }) }) };
  // Session-scope lookup for product end users: every caller here owns the session they name, so
  // the decision is made by the approval authority and the session check, not by the scope gate.
  const spacesWorker = { fetch: vi.fn(async () => Response.json({ owned_by_caller: true, group_member_access: false, private_scratchpad: false })) };
  const value = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: database,
    SPACES_WORKER: spacesWorker,
    HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => hitl },
    NAELAO_AGENT_DO: { idFromString: (v: string) => v, get: () => ({ fetch: async () => Response.json({}) }) },
  } as never;
  return { value, hitl, audited };
}

async function approveAs(sessionId: string, userId: string, bindings: ReturnType<typeof privateApprovalEnv>, role: string) {
  return app.request(`/spaces/space-a/sessions/${sessionId}/approvals/approval-private-1/approve`, {
    method: "PUT",
    headers: {
      "x-naelao-tenant-id": "tenant-a",
      "x-naelao-user-id": userId,
      "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    },
  }, bindings.value, { waitUntil: vi.fn() } as never);
}

describe("D14.M2.2 approval authority", () => {
  it("T0-1: the member who owns the bot approves a private-chat action (200)", async () => {
    const bindings = privateApprovalEnv();
    const res = await approveAs("private-session", "owner-b", bindings, "product_end_user");
    expect(res.status).toBe(200);
    expect(bindings.hitl.fetch).toHaveBeenCalledWith(APPROVE, expect.objectContaining({ method: "PUT" }));
    // D19.8.8: one audit row naming the decider (actor, resource, action), without the tool input.
    expect(bindings.audited).toHaveLength(1);
    expect(bindings.audited[0]).toEqual(expect.arrayContaining(["owner-b", "approval-private-1", "approve", "tenant-a"]));
    expect(JSON.stringify(bindings.audited[0])).not.toContain("amount");
  });

  it("T0-2: a Space admin on the admin path cannot approve a private-chat action (403), and nothing is decided", async () => {
    const bindings = privateApprovalEnv();
    const res = await approveAs("private-session", "admin-c", bindings, "admin");
    expect(res.status).toBe(403);
    expect(bindings.hitl.fetch).not.toHaveBeenCalledWith(APPROVE, expect.objectContaining({ method: "PUT" }));
  });

  it("T0-3: approving through a different session's URL returns 404 and does not decide the row", async () => {
    const bindings = privateApprovalEnv();
    const res = await approveAs("other-session", "owner-b", bindings, "product_end_user");
    expect(res.status).toBe(404);
    expect(bindings.hitl.fetch).not.toHaveBeenCalledWith(APPROVE, expect.objectContaining({ method: "PUT" }));
  });

  it("a plain member who is not the bot owner cannot approve a private-chat action (403)", async () => {
    const bindings = privateApprovalEnv();
    const res = await approveAs("private-session", "caller-a", bindings, "product_end_user");
    expect(res.status).toBe(403);
    expect(bindings.hitl.fetch).not.toHaveBeenCalledWith(APPROVE, expect.objectContaining({ method: "PUT" }));
  });

  it("a Space-level approval with no recorded bot owner is still decided by a Space admin (200)", async () => {
    const bindings = privateApprovalEnv({ recordedOwner: false });
    const res = await approveAs("private-session", "admin-c", bindings, "admin");
    expect(res.status).toBe(200);
    expect(bindings.hitl.fetch).toHaveBeenCalledWith(APPROVE, expect.objectContaining({ method: "PUT" }));
  });

  it("a Space-level approval with no recorded bot owner is refused to a plain member (403)", async () => {
    const bindings = privateApprovalEnv({ recordedOwner: false });
    const res = await approveAs("private-session", "caller-a", bindings, "product_end_user");
    expect(res.status).toBe(403);
    expect(bindings.hitl.fetch).not.toHaveBeenCalledWith(APPROVE, expect.objectContaining({ method: "PUT" }));
  });
});
