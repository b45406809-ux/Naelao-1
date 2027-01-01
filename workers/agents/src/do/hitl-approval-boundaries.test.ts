import { describe, expect, it, vi } from "vitest";
import { HITLApprovalDO } from "./HITLApprovalDO.js";
import { createDOSqlStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";

function createApprovalDO(): HITLApprovalDO {
  const storage = {
    sql: createDOSqlStorage(),
    getAlarm: async () => null,
    setAlarm: async () => {},
    deleteAlarm: async () => {},
  };
  const ctx = { storage };
  return new HITLApprovalDO(ctx as never, {} as never);
}

async function call(
  instance: HITLApprovalDO,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<{ response: Response; json: any }> {
  const response = await instance.fetch(new Request(`http://hitl${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { response, json: await response.json() };
}

function request(session_id: string, extra: Record<string, unknown> = {}) {
  return {
    run_id: `run-${session_id}`,
    session_id,
    tool_name: "write_file",
    tool_input: { path: "notes.txt" },
    action_description: "Write a note",
    ...extra,
  };
}

describe("HITLApprovalDO request boundaries", () => {
  it("filters a real session while preserving the space-wide inbox contract", async () => {
    const instance = createApprovalDO();
    await call(instance, "/requests", "POST", request("session-a"));
    await call(instance, "/requests", "POST", request("session-b"));

    const scoped = await call(instance, "/requests?session_id=session-a");
    expect(scoped.json.approvals).toHaveLength(1);
    expect(scoped.json.approvals[0].session_id).toBe("session-a");

    const inbox = await call(instance, "/requests?session_id=inbox");
    expect(inbox.json.approvals).toHaveLength(2);
  });

  it("lists guest approvals only for their designated bot owner", async () => {
    const instance = createApprovalDO();
    const created = await call(instance, "/requests", "POST", request("group-chat", {
      approver_user_id: "owner-b", approval_group_thread_id: "group-thread", approval_guest_bot_id: "bot-b",
    }));
    const approvalId = created.json.approval_id as string;

    expect((await call(instance, `/requests/${approvalId}`)).json).toMatchObject({
      approver_user_id: "owner-b", approval_group_thread_id: "group-thread", approval_guest_bot_id: "bot-b",
    });
    expect((await call(instance, "/requests?session_id=inbox&viewer_user_id=caller-a")).json.approvals).toHaveLength(0);
    expect((await call(instance, "/requests?session_id=inbox&viewer_user_id=owner-b")).json.approvals).toMatchObject([
      { id: approvalId, approver_user_id: "owner-b" },
    ]);
  });

  it("paginates approval lists with a bounded page size and rejects invalid offsets", async () => {
    const instance = createApprovalDO();
    for (let i = 0; i < 51; i++) await call(instance, "/requests", "POST", request("busy"));
    const first = await call(instance, "/requests?session_id=busy");
    expect(first.json.approvals).toHaveLength(50);
    expect(first.json).toMatchObject({ has_more: true, next_offset: 50 });
    const second = await call(instance, "/requests?session_id=busy&offset=50");
    expect(second.json.approvals).toHaveLength(1);
    expect(second.json).toMatchObject({ has_more: false, next_offset: null });
    expect((await call(instance, "/requests?session_id=busy&offset=-1")).response.status).toBe(400);
  });

  it("rejects malformed or oversized approval fields before inserting a row", async () => {
    const instance = createApprovalDO();
    expect((await call(instance, "/requests", "POST", null)).response.status).toBe(400);
    expect((await call(instance, "/requests", "POST", request("s", { ttl_ms: 8 * 24 * 60 * 60 * 1000 }))).response.status).toBe(400);
    expect((await call(instance, "/requests", "POST", request("s", { tool_input: { text: "x".repeat(70_000) } }))).response.status).toBe(400);
    expect((await call(instance, "/requests", "POST", request("s", { options: [1] }))).response.status).toBe(400);
    expect((await call(instance, "/requests", "POST", request("s", { resume_do_id: 42 }))).response.status).toBe(400);
    expect((await call(instance, "/requests", "POST", request("s", { approver_user_id: "" }))).response.status).toBe(400);
    expect((await call(instance, "/requests", "POST", request("s", { approval_group_thread_id: "group-thread" }))).response.status).toBe(400);
    expect((await call(instance, "/requests")).json.approvals).toHaveLength(0);
  });

  it("times out a pending approval at expiry instead of allowing a late approval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const instance = createApprovalDO();
    const created = await call(instance, "/requests", "POST", request("s", { ttl_ms: 1000 }));
    const id = created.json.approval_id as string;
    vi.advanceTimersByTime(1000);
    const approved = await call(instance, `/requests/${id}/approve`, "PUT");
    expect(approved.response.status).toBe(409);
    expect(approved.json).toMatchObject({ error: "approval_expired", current_status: "timeout" });
    expect((await call(instance, `/requests/${id}`)).json.status).toBe("timeout");
    vi.useRealTimers();
  });

  it("redeems an approved request once and requires its exact run and action", async () => {
    const instance = createApprovalDO();
    const created = await call(instance, "/requests", "POST", request("s"));
    const id = created.json.approval_id as string;
    await call(instance, `/requests/${id}/approve`, "PUT");
    expect((await call(instance, `/requests/${id}/consume`, "POST", { run_id: "wrong", tool_name: "write_file" })).json.reason).toBe("run_id_mismatch");
    expect((await call(instance, `/requests/${id}/consume`, "POST", { run_id: "run-s", tool_name: "delete_file" })).json.reason).toBe("action_mismatch");
    expect((await call(instance, `/requests/${id}/consume`, "POST", { run_id: "run-s", tool_name: "write_file" })).json).toEqual({ consumed: true });
    expect((await call(instance, `/requests/${id}/consume`, "POST", { run_id: "run-s", tool_name: "write_file" })).json.reason).toBe("already_consumed");
  });

  it("handles null approval action bodies and expires questions before accepting an answer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const instance = createApprovalDO();
    const created = await call(instance, "/requests", "POST", request("s", { kind: "question", question: "Continue?", ttl_ms: 1000 }));
    const id = created.json.approval_id as string;
    expect((await call(instance, `/requests/${id}/approve`, "PUT")).json.error).toBe("question_needs_answer");
    expect((await call(instance, `/requests/${id}/reject`, "PUT", null)).response.status).toBe(400);
    expect((await call(instance, `/requests/${id}/consume`, "POST", null)).json.reason).toBe("bad_request");
    vi.advanceTimersByTime(1000);
    const answered = await call(instance, `/requests/${id}/answer`, "PUT", { answer: "yes" });
    expect(answered.response.status).toBe(409);
    expect(answered.json.error).toBe("approval_expired");
    vi.useRealTimers();
  });

  it("closes only a finished planner's worker requests in that session", async () => {
    const instance = createApprovalDO();
    const since = new Date(Date.now() - 1000).toISOString();
    await call(instance, "/requests", "POST", request("chat", { run_id: "dispatch:t1" }));
    await call(instance, "/requests", "POST", request("chat", { run_id: "planner-run" }));
    await call(instance, "/requests", "POST", request("other", { run_id: "dispatch2:t1" }));
    const closed = await call(instance, "/close-worker-requests", "POST", { session_id: "chat", since });
    expect(closed.json.closed).toBe(1);
    const all = await call(instance, "/requests?session_id=inbox");
    expect(all.json.approvals.map((a: any) => `${a.session_id}/${a.run_id}`).sort()).toEqual(["chat/planner-run", "other/dispatch2:t1"]);
  });

  it("keeps a waiting worker's request open when its planner finishes and lists closed ones as decided (D-072)", async () => {
    const instance = createApprovalDO();
    const since = new Date(Date.now() - 1000).toISOString();
    await call(instance, "/requests", "POST", request("chat", { run_id: "dispatch:waiting" }));
    await call(instance, "/requests", "POST", request("chat", { run_id: "dispatch:done" }));
    const closed = await call(instance, "/close-worker-requests", "POST", { session_id: "chat", since, keep_run_ids: ["dispatch:waiting"] });
    expect(closed.json.closed).toBe(1);
    const pending = await call(instance, "/requests?session_id=inbox");
    expect(pending.json.approvals.map((a: any) => a.run_id)).toEqual(["dispatch:waiting"]);
    const decided = await call(instance, "/requests?session_id=inbox&state=decided");
    expect(decided.json.approvals.map((a: any) => `${a.run_id}/${a.status}`)).toEqual(["dispatch:done/timeout"]);
    const bad = await call(instance, "/close-worker-requests", "POST", { session_id: "chat", since, keep_run_ids: [42] });
    expect(bad.response.status).toBe(400);
  });

  it("closes parked worker requests only when a newer run starts in the same session (D07.P14)", async () => {
    const instance = createApprovalDO();
    await call(instance, "/requests", "POST", request("chat", { run_id: "dispatch:parked" }));
    await call(instance, "/requests", "POST", request("other", { run_id: "dispatch2:parked" }));
    const before = new Date(Date.now() + 1000).toISOString();
    const closed = await call(instance, "/supersede-worker-requests", "POST", { session_id: "chat", before });
    expect(closed.json.closed).toBe(1);
    const decided = await call(instance, "/requests?session_id=inbox&state=decided");
    expect(decided.json.approvals.map((a: any) => `${a.run_id}/${a.status}`)).toEqual(["dispatch:parked/timeout"]);
    expect((await call(instance, "/supersede-worker-requests", "POST", { session_id: "chat" })).response.status).toBe(400);
  });

  it("keeps a scheduled run's own request when the run ends or the chat is used again", async () => {
    const instance = createApprovalDO();
    const since = new Date(Date.now() - 1000).toISOString();
    await call(instance, "/requests", "POST", request("chat", { run_id: "scheduled-job:j1:-5" }));
    expect((await call(instance, "/close-worker-requests", "POST", { session_id: "chat", since })).json.closed).toBe(0);
    const before = new Date(Date.now() + 1000).toISOString();
    expect((await call(instance, "/supersede-worker-requests", "POST", { session_id: "chat", before })).json.closed).toBe(0);
    const pending = await call(instance, "/requests?session_id=inbox");
    expect(pending.json.approvals.map((a: any) => a.run_id)).toEqual(["scheduled-job:j1:-5"]);
  });

  it("keeps only the newest ask of a repeating schedule waiting, and expires the earlier one", async () => {
    const instance = createApprovalDO();
    for (const run of ["scheduled-job:j1:1", "scheduled-job:j2:1", "scheduled-job:j1:2"]) {
      await call(instance, "/requests", "POST", request("chat", { run_id: run }));
    }
    const pending = await call(instance, "/requests?session_id=inbox");
    expect(pending.json.approvals.map((a: any) => a.run_id).sort()).toEqual(["scheduled-job:j1:2", "scheduled-job:j2:1"]);
  });
});
