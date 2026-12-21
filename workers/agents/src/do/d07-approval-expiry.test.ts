// D07 / spec addendum 2026-12-20 requirement 3: an approval that cannot resume is EXPIRED, not answered.
import { describe, expect, it } from "vitest";
import { HITLApprovalDO } from "./HITLApprovalDO.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";
import { createDOSqlStorage, createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";

function createApprovalDO(): HITLApprovalDO {
  const storage = { sql: createDOSqlStorage(), getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} };
  return new HITLApprovalDO({ storage } as never, {} as never);
}

async function call(instance: HITLApprovalDO, path: string, method = "GET", body?: unknown): Promise<{ status: number; json: any }> {
  const response = await instance.fetch(new Request(`http://hitl${path}`, {
    method, headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: response.status, json: await response.json() };
}

describe("D07 approval expiry when the paused work cannot resume", () => {
  it("ends an answered approval as expired with a reason code, listed as decided not pending", async () => {
    const instance = createApprovalDO();
    const created = await call(instance, "/requests", "POST", {
      run_id: "worker-run-1", session_id: "parent-chat", tool_name: "browser.navigate",
      tool_input: { url: "https://example.com" }, action_description: "Open example.com",
      kind: "question", question: "Open example.com?", options: ["Yes", "No"],
    });
    const id = created.json.approval_id as string;
    expect((await call(instance, `/requests/${id}/answer`, "PUT", { answer: "Yes" })).json.status).toBe("answered");

    const expired = await call(instance, `/requests/${id}/expire`, "POST", { reason_code: "resume_target_missing" });
    expect(expired.status).toBe(200);
    expect(expired.json).toMatchObject({ id, status: "expired", reason_code: "resume_target_missing" });

    const row = await call(instance, `/requests/${id}`);
    expect(row.json).toMatchObject({ status: "expired", expired_reason_code: "resume_target_missing" });

    const pending = await call(instance, "/requests?session_id=parent-chat");
    expect(pending.json.approvals.map((a: { id: string }) => a.id)).not.toContain(id);
    const decided = await call(instance, "/requests?state=decided");
    expect(decided.json.approvals.find((a: { id: string }) => a.id === id)).toMatchObject({ status: "expired" });

    // An expired approval cannot be answered afterwards.
    const late = await call(instance, `/requests/${id}/answer`, "PUT", { answer: "No" });
    expect(late.status).toBe(409);
  });

  it("refuses to expire an approval that was already consumed or rejected by a person", async () => {
    const instance = createApprovalDO();
    const created = await call(instance, "/requests", "POST", {
      run_id: "run-2", session_id: "s2", tool_name: "write_file", tool_input: {}, action_description: "Write",
    });
    const id = created.json.approval_id as string;
    await call(instance, `/requests/${id}/reject`, "PUT", { reason: "no" });
    const expired = await call(instance, `/requests/${id}/expire`, "POST", { reason_code: "resume_target_missing" });
    expect(expired.status).toBe(409);
    expect((await call(instance, `/requests/${id}`)).json.status).toBe("rejected");
  });

  it("fails closed when the suspended-run checkpoint cannot be saved: refuses and expires the approval", async () => {
    const storage = createDOStorage();
    const realExec = storage.sql.exec.bind(storage.sql);
    storage.sql.exec = ((query: string, ...params: unknown[]) => {
      if (/INSERT OR REPLACE INTO suspended_runs/.test(query)) throw new Error("simulated insert failure");
      return realExec(query, ...params);
    }) as typeof storage.sql.exec;
    const expiries: Array<{ path: string; body: unknown }> = [];
    const pending: Promise<unknown>[] = [];
    const hitl = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname.endsWith("/expire")) expiries.push({ path: url.pathname, body: await request.clone().json() });
          return Response.json({ id: "appr-1", status: "expired" });
        },
      }),
    };
    const instance = new NaelaoAgentDO({ storage, id: { toString: () => "worker-do" },
      waitUntil: (p: Promise<unknown>) => { pending.push(p); } } as never, { HITL_APPROVAL_DO: hitl } as never);
    const persist = (instance as unknown as { persistSuspendedRun: (...args: unknown[]) => unknown }).persistSuspendedRun.bind(instance);
    const ok = persist({ approval_id: "appr-1", action_name: "browser.navigate", params: { url: "https://example.com" }, steps_completed: [] }, {
      runId: "worker-run-1", spaceId: "space", tenantId: "tenant", agentId: "agent", sessionId: "parent-chat",
      goal: "open example.com", approvalPolicyFingerprint: "fp",
    });
    await Promise.all(pending);
    expect(ok).toBe(false);
    expect(expiries).toEqual([{ path: "/requests/appr-1/expire", body: { reason_code: "checkpoint_not_saved" } }]);
  });

  it("ends an approval as expired, not answered, when its checkpoint no longer matches the approved action", async () => {
    const storage = createDOStorage();
    const expiries: Array<{ path: string; body: unknown }> = [];
    const pending: Promise<unknown>[] = [];
    let hitlStatus: Record<string, unknown> = {};
    const hitl = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname.endsWith("/expire")) {
            expiries.push({ path: url.pathname, body: await request.clone().json() });
            return Response.json({ id: "appr-9", status: "expired", reason_code: "resume_action_changed" });
          }
          return Response.json(hitlStatus);
        },
      }),
    };
    const instance = new NaelaoAgentDO({ storage, id: { toString: () => "worker-do" },
      waitUntil: (p: Promise<unknown>) => { pending.push(p); } } as never, { HITL_APPROVAL_DO: hitl } as never);
    const internals = instance as unknown as {
      ensureInit: () => void;
      persistSuspendedRun: (...args: unknown[]) => boolean;
      resumeApprovedRun: (approvalId: string) => Promise<Response>;
    };
    internals.ensureInit();
    expect(internals.persistSuspendedRun({ approval_id: "appr-9", action_name: "browser.navigate", params: { url: "https://example.com" }, steps_completed: [] }, {
      runId: "worker-run-9", spaceId: "space", tenantId: "tenant", agentId: "agent", sessionId: "parent-chat",
      goal: "open example.com", approvalPolicyFingerprint: "fp",
    })).toBe(true);
    // The person approved a DIFFERENT action than the one the checkpoint holds.
    hitlStatus = { status: "approved", kind: "approval", run_id: "worker-run-9", tool_name: "browser.click",
      tool_input: JSON.stringify({ url: "https://example.com" }) };
    const response = await internals.resumeApprovedRun("appr-9");
    await Promise.all(pending);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ resumed: false });
    expect(expiries).toEqual([{ path: "/requests/appr-9/expire", body: { reason_code: "resume_action_changed" } }]);
  });
});
