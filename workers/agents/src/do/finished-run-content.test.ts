// P30.11 and P30.12: what a finished paused run or approval still holds. Every value here is made up.
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { HITLApprovalDO } from "./HITLApprovalDO.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

vi.mock("cloudflare:workers", async (original) => ({ ...await original<object>(),
  DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }));

const PASSWORD = "madeup-Passw0rd-91";

function agent() {
  const storage = createDOStorage();
  const made = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never, { PLATFORM_SECRET: "test-secret" } as never);
  (made as unknown as { ensureInit(): void }).ensureInit();
  const sql = storage.sql;
  const suspended = (id: string) => sql.exec(`INSERT INTO suspended_runs (approval_id, run_id, space_id, tenant_id, agent_id, session_id, goal, action_name,
    action_input_json, context_json, channel_json, steps_json, created_at) VALUES (?, 'r', 's', 't', 'a', 'x', 'GOAL', 'mail.send', 'INPUT', 'CONTEXT', 'CHANNEL', '["STEP"]', 'now')`, id);
  const interrupted = (id: string) => sql.exec(`INSERT INTO interrupted_runs (run_id, space_id, tenant_id, agent_id, session_id, goal, reason, steps_json, created_at)
    VALUES (?, 's', 't', 'a', 'x', 'GOAL', 'REASON', '["STEP"]', 1)`, id);
  const row = (table: string, key: string, id: string) => sql.exec(`SELECT * FROM ${table} WHERE ${key} = ?`, id).toArray()[0] as Record<string, unknown>;
  return { sql, suspended, interrupted, row };
}

describe("finished paused runs hold no content", () => {
  it.each(["resumed", "rejected", "stale", "budget_exhausted"])("a suspended run that is %s", (status) => {
    const { sql, suspended, row } = agent();
    suspended("ap");
    sql.exec(`UPDATE suspended_runs SET status = 'resuming' WHERE approval_id = 'ap'`);
    expect(row("suspended_runs", "approval_id", "ap")).toMatchObject({ goal: "GOAL", action_input_json: "INPUT", steps_json: '["STEP"]' });
    sql.exec(`UPDATE suspended_runs SET status = ? WHERE approval_id = 'ap'`, status);
    expect(row("suspended_runs", "approval_id", "ap")).toMatchObject({ status, run_id: "r", action_name: "mail.send", goal: "",
      action_input_json: null, context_json: null, channel_json: null, steps_json: "[]" });
  });

  it.each(["continued", "superseded", "dismissed"])("an interrupted run that is %s", (status) => {
    const { sql, interrupted, row } = agent();
    interrupted("ir");
    sql.exec(`UPDATE interrupted_runs SET status = ? WHERE run_id = 'ir'`, status);
    expect(row("interrupted_runs", "run_id", "ir")).toMatchObject({ status, goal: "", reason: "", steps_json: "[]" });
  });

  it("leaves rows that had already finished", () => {
    const { suspended, row, sql } = agent();
    suspended("old");
    sql.exec(`DROP TRIGGER suspended_runs_forget`);
    sql.exec(`UPDATE suspended_runs SET status = 'resumed' WHERE approval_id = 'old'`);
    expect(row("suspended_runs", "approval_id", "old")).toMatchObject({ goal: "GOAL", steps_json: '["STEP"]' });
  });
});

describe("resuming still gets everything it needs", () => {
  it("hands the whole checkpoint to the resumed run, then empties it; a retry runs nothing", async () => {
    const storage = createDOStorage();
    const asked: string[] = [];
    const hitl = { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      asked.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ status: "approved", kind: "approval", run_id: "r", tool_name: "mail.send", tool_input: '{"to":"a@example.test"}' });
    } }) };
    const made = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never,
      { PLATFORM_SECRET: "test-secret", HITL_APPROVAL_DO: hitl } as never);
    const internals = made as unknown as { ensureInit(): void; handleScriptRun: unknown; resumeApprovedRun(id: string): Promise<Response> };
    internals.ensureInit();
    storage.sql.exec(`INSERT INTO suspended_runs (approval_id, run_id, space_id, tenant_id, agent_id, session_id, goal, action_name,
      action_input_json, approval_policy_fingerprint, steps_json, created_at) VALUES ('ap', 'r', 's', 't', 'a', '', 'Send it', 'mail.send',
      '{"to":"a@example.test"}', 'f', '[{"name":"crm.read","params":{},"ok":true}]', 'now')`);
    const runs: Array<{ goal: string; continuation: Record<string, unknown> }> = [];
    internals.handleScriptRun = async (request: Request, continuation: Record<string, unknown>) => {
      runs.push({ goal: ((await request.json()) as { goal: string }).goal, continuation });
      return Response.json({ result: { ok: true } });
    };

    expect(await (await internals.resumeApprovedRun("ap")).json()).toMatchObject({ resumed: true });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ goal: "Send it", continuation: { ledgerKey: "r", resumeSteps: [{ name: "crm.read", ok: true }],
      approvedActionEvidence: { actionName: "mail.send", actionInputJson: '{"to":"a@example.test"}' } } });
    expect(storage.sql.exec(`SELECT status, goal, steps_json FROM suspended_runs`).toArray()[0]).toEqual({ status: "resumed", goal: "", steps_json: "[]" });
    expect(asked).toContain("POST /requests/ap/used");

    expect(await (await internals.resumeApprovedRun("ap")).json()).toMatchObject({ resumed: false });
    expect(runs).toHaveLength(1);
  });
});

async function approvals() {
  const storage = createDOStorage();
  Object.assign(storage, { setAlarm: async () => undefined, getAlarm: async () => null });
  const made = new HITLApprovalDO({ storage } as never, {} as never);
  const call = async (path: string, method = "GET", body?: unknown) => (await made.fetch(new Request(`http://hitl${path}`,
    { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }))).json() as Promise<Record<string, unknown>>;
  const open = async (extra: Record<string, unknown> = {}) => String((await call("/requests", "POST", { run_id: "r", session_id: "x", tool_name: "mail.send",
    tool_input: { to: "a@example.test", password: PASSWORD }, action_description: `Sign in with password=${PASSWORD}`, ttl_ms: 60_000, ...extra })).approval_id);
  const stored = (id: string) => JSON.stringify(storage.sql.exec(`SELECT * FROM approvals WHERE id = ?`, id).toArray());
  return { call, open, stored };
}

describe("approvals that can no longer run are filtered", () => {
  it("leaves a waiting one and an approved, unused one exact", async () => {
    const { call, open, stored } = await approvals();
    const id = await open();
    await call(`/requests/${id}/used`, "POST");
    expect(stored(id)).toContain(PASSWORD);
    await call(`/requests/${id}/approve`, "PUT");
    expect(JSON.parse(String((await call(`/requests/${id}`)).tool_input))).toEqual({ to: "a@example.test", password: PASSWORD });
  });

  it.each([
    ["used", async (call: Awaited<ReturnType<typeof approvals>>["call"], id: string) => { await call(`/requests/${id}/approve`, "PUT"); await call(`/requests/${id}/used`, "POST"); }, "approved"],
    ["consumed", async (call: Awaited<ReturnType<typeof approvals>>["call"], id: string) => { await call(`/requests/${id}/approve`, "PUT"); await call(`/requests/${id}/consume`, "POST", { run_id: "r", tool_name: "mail.send" }); }, "approved"],
    ["refused", async (call: Awaited<ReturnType<typeof approvals>>["call"], id: string) => { await call(`/requests/${id}/reject`, "PUT"); }, "rejected"],
    ["expired", async (call: Awaited<ReturnType<typeof approvals>>["call"], id: string) => { await call(`/requests/${id}/expire`, "POST", { reason_code: "resume_checkpoint_stale" }); }, "expired"],
  ] as const)("when %s", async (_name, act, status) => {
    const { call, open, stored } = await approvals();
    const id = await open();
    await act(call, id);
    expect(stored(id)).not.toContain(PASSWORD);
    const row = await call(`/requests/${id}`);
    expect(row).toMatchObject({ status, run_id: "r", tool_name: "mail.send" });
    expect(row.resolved_at).toBeTruthy();
    expect(JSON.parse(String(row.tool_input))).toEqual({ to: "a@example.test", password: "[secret removed]" });
  });

  it("when closed because the task ended or was replaced", async () => {
    for (const [path, body] of [["/close-worker-requests", { session_id: "x", since: "2000-01-01" }], ["/supersede-worker-requests", { session_id: "x", before: "2999-01-01" }]] as const) {
      const { call, open, stored } = await approvals();
      const id = await open({ run_id: "worker:1" });
      expect(await call(path, "POST", body)).toEqual({ closed: 1 });
      expect(stored(id)).not.toContain(PASSWORD);
    }
  });
});
