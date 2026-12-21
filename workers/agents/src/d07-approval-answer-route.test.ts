// D07 / spec addendum 2026-12-20 requirement 4: only Space owners and admins answer a delegated
// worker's approval. Drives the real approval answer route through the app with a fake D1.
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";

function fakeDb(memberRole: string | null) {
  return {
    prepare(sql: string) {
      const first = async () => {
        if (sql.includes("JOIN space_members")) return memberRole ? { role: memberRole } : null;
        if (sql.includes("FROM spaces WHERE id") || sql.includes("SELECT s.id FROM spaces s")) return { id: "space" };
        if (sql.includes("FROM org_members")) return { role: memberRole ?? "member" };
        return null;
      };
      return { bind: () => ({ first, all: async () => ({ results: [] }), run: async () => ({ success: true }) }), first };
    },
  };
}

function harness(memberRole: string | null, options: { resumeDoId?: string | null; suspendedStatus?: string | null; row?: Record<string, unknown> } = {}) {
  const hitlCalls: Array<{ method: string; path: string; body?: unknown }> = [];
  const hitl = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: Request | string, init?: RequestInit) => {
        const request = typeof input === "string" ? new Request(input, init) : input;
        const path = new URL(request.url).pathname;
        hitlCalls.push({ method: request.method, path, ...(request.method === "POST" ? { body: await request.clone().json() } : {}) });
        if (request.method === "GET") return Response.json({ id: "appr-w1", session_id: "chat-1", status: "pending", kind: "question", resume_do_id: options.resumeDoId ?? null, ...options.row });
        return Response.json({ id: "appr-w1", status: "answered" });
      },
    }),
  };
  const spacesWorker = { fetch: async () => Response.json({ owned_by_caller: true }) };
  // The paused run's own DO: reports its suspended-run row for this approval (null = no row).
  const agentDo = {
    idFromString: (id: string) => id,
    get: () => ({
      fetch: async (input: Request | string) => {
        const url = new URL(typeof input === "string" ? input : input.url);
        if (url.pathname === "/script/resume-status") return Response.json({ status: options.suspendedStatus ?? null, resumed_run_id: null });
        return Response.json({});
      },
    }),
  };
  const env = { PLATFORM_SECRET: "secret", PLATFORM_DB: fakeDb(memberRole), HITL_APPROVAL_DO: hitl, SPACES_WORKER: spacesWorker,
    NAELAO_AGENT_DO: agentDo } as never;
  return { env, hitlCalls };
}

async function answer(env: unknown, userId: string, role = "product_end_user") {
  return app.fetch(new Request("https://agents.test/spaces/space/sessions/chat-1/approvals/appr-w1/answer", {
    method: "PUT",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-user-id": userId,
      "x-naelao-role": role, "x-naelao-internal-token": await mintInternalToken("secret", "tenant") },
    body: JSON.stringify({ answer: "Yes" }),
  }), env as never, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as never);
}

describe("D07 delegated-worker approval answer authority", () => {
  it("refuses a plain Space member and never writes the answer", async () => {
    const { env, hitlCalls } = harness("member");
    const response = await answer(env, "member-user");
    expect(response.status).toBe(403);
    expect(hitlCalls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("lets a Space owner answer and writes the answer", async () => {
    const { env, hitlCalls } = harness("owner");
    const response = await answer(env, "owner-user");
    expect(response.status).toBe(200);
    expect(hitlCalls.some((call) => call.method === "PUT" && call.path === "/requests/appr-w1/answer")).toBe(true);
  });

  it("does not record an answer whose paused run is gone: the approval ends as expired with a reason code", async () => {
    const { env, hitlCalls } = harness("owner", { resumeDoId: "do-worker-1", suspendedStatus: null });
    const response = await answer(env, "owner-user");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "approval_expired", reason_code: "resume_target_missing" });
    expect(hitlCalls.some((call) => call.method === "PUT")).toBe(false);
    expect(hitlCalls).toContainEqual({ method: "POST", path: "/requests/appr-w1/expire", body: { reason_code: "resume_target_missing" } });
  });

  it("records the answer when the paused run can still resume", async () => {
    const { env, hitlCalls } = harness("owner", { resumeDoId: "do-worker-1", suspendedStatus: "suspended" });
    const response = await answer(env, "owner-user");
    expect(response.status).toBe(200);
    expect(hitlCalls.some((call) => call.method === "PUT" && call.path === "/requests/appr-w1/answer")).toBe(true);
    expect(hitlCalls.some((call) => call.method === "POST")).toBe(false);
  });

  it("lets a fresh worker approval through while the worker is still inside its inline wait (D07.P14)", async () => {
    const { env, hitlCalls } = harness("owner", { resumeDoId: "do-worker-1", suspendedStatus: null,
      row: { run_id: "planner:t1", created_at: new Date(Date.now() - 20_000).toISOString() } });
    const response = await answer(env, "owner-user");
    expect(response.status).toBe(200);
    expect(hitlCalls.some((call) => call.method === "PUT" && call.path === "/requests/appr-w1/answer")).toBe(true);
    expect(hitlCalls.some((call) => call.path.endsWith("/expire"))).toBe(false);
  });

  it("still expires an old worker approval whose paused run is gone", async () => {
    const { env } = harness("owner", { resumeDoId: "do-worker-1", suspendedStatus: null,
      row: { run_id: "planner:t1", created_at: new Date(Date.now() - 300_000).toISOString() } });
    expect((await answer(env, "owner-user")).status).toBe(409);
  });
});
