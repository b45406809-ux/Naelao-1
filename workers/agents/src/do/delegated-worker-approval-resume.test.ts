import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";
import { verifyDelegationContract, type DelegationContract } from "../script-engine/delegation-contract.js";

const secret = "test-signing-key";

function reconstructContract(body: Record<string, any>, request: Request): DelegationContract {
  const context = body.context as Record<string, any>;
  return {
    tenantId: body.tenantId, spaceId: body.spaceId, ...(body.projectId ? { projectId: body.projectId } : {}),
    actorId: body.userId, agentId: body.agentId,
    rootRunId: context.root_run_id, parentRunId: context.parent_run_id, parentDoId: context.parent_do_id,
    workerId: context.sub_agent_id,
    ...(Number.isSafeInteger(context.worker_attempt) ? { workerAttempt: context.worker_attempt } : {}),
    depth: context.delegation_depth, planner: context.delegation_planner,
    maxTokens: context.max_tokens, maxSteps: context.max_steps,
    ...(typeof context.runtime_capability === "string" ? { runtimeCapability: context.runtime_capability } : {}),
    model: body.model, role: body.functionalRole,
    ...(request.headers.get("x-naelao-role") ? { callerRole: request.headers.get("x-naelao-role")! } : {}),
    ...(typeof body.workspaceBranch === "string" ? { workspaceBranch: body.workspaceBranch } : {}),
    ...(Array.isArray(context.file_paths) ? { filePaths: context.file_paths } : {}),
    ...(typeof context.worker_resume_authorized === "boolean" ? { resumeAuthorized: context.worker_resume_authorized } : {}),
    maxTier: context.delegation_max_tier, localOnly: body.airGappedOnly === true,
    ...(typeof body.localMachineId === "string" ? { localModelMachine: body.localMachineId } : {}),
  };
}

describe("delegated worker approval resume", () => {
  it.each([
    { claimBeforeResult: true, acknowledgement: 200 },
    { claimBeforeResult: false, acknowledgement: 409 },
  ])("handles the parent acknowledgement $acknowledgement after a resumed child", async ({ claimBeforeResult, acknowledgement }) => {
    const parentDoId = "planner-do";
    const workerId = `${"c".repeat(64)}:browser`;
    const input = '{"url":"https://example.com"}';
    const delegation: DelegationContract = {
      tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", agentId: "worker-agent",
      rootRunId: "root-run", parentRunId: "planner-run", parentDoId, workerId, workerAttempt: 1,
      depth: 2, planner: false, maxTokens: 500, maxSteps: 5, model: "local/test-model",
      role: "worker", callerRole: "product_end_user", maxTier: 5, localOnly: true,
    };
    const parentStorage = Object.assign(createDOStorage(), { get: async () => undefined });
    const childStorage = createDOStorage();
    const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", parentDoId };
    const parent = new NaelaoAgentDO({ storage: parentStorage, id: { toString: () => parentDoId } } as never,
      { PLATFORM_SECRET: secret } as never);
    const updates: number[] = [];
    const parentFetch = async (request: Request) => {
      const response = await parent.fetch(request);
      if (new URL(request.url).pathname.endsWith("/session-update")) updates.push(response.status);
      return response;
    };
    const child = new NaelaoAgentDO({ storage: childStorage, id: { toString: () => "worker-do" } } as never, {
      PLATFORM_SECRET: secret,
      NAELAO_AGENT_DO: { idFromString: (id: string) => id, get: (id: string) => {
        expect(id).toBe(parentDoId);
        return { fetch: parentFetch };
      } },
      HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({
        status: "approved", kind: "approval", run_id: "paused-run", tool_name: "browser.navigate", tool_input: input,
      }) }) },
    } as never);

    // Run each DO's real boot schema before restoring its synthetic waiting row.
    await parent.fetch(new Request("http://agent/fixture-init"));
    await child.fetch(new Request("http://agent/fixture-init"));
    parentStorage.sql.exec(`INSERT INTO sub_agents (id,parent_run_id,goal,status,configuration_json)
      VALUES (?,?,?,'awaiting_human_input',?)`, workerId, delegation.parentRunId, "Read heading", JSON.stringify(scope));
    childStorage.sql.exec(`INSERT INTO suspended_runs (approval_id,run_id,space_id,tenant_id,agent_id,session_id,
      project_id,user_id,caller_role,model,goal,action_name,action_input_json,approval_policy_fingerprint,delegation_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, "approved-browser", "paused-run", delegation.spaceId, delegation.tenantId,
      delegation.agentId, "subagent-browser-worker", delegation.projectId, delegation.actorId, delegation.callerRole,
      delegation.model, "Read heading", "browser.navigate", input, "fixture-policy", JSON.stringify(delegation), "2026-12-15");

    // Stand in only for the script execution. Approvals, parent claim, and child result reporting
    // still run through the real handlers and SQLite; no model, browser, or network is used.
    const run = vi.fn(async (request: Request, options: { approvedActionEvidence?: unknown }) => {
      const body = await request.clone().json() as Record<string, any>;
      const context = body.context;
      expect(body.sessionId).toBe("subagent-browser-worker");
      expect(options.approvedActionEvidence).toEqual({
        actionName: "browser.navigate", actionInputJson: input, approvalPolicyFingerprint: "fixture-policy",
      });
      await expect(verifyDelegationContract(reconstructContract(body, request), context.delegation_token, secret)).resolves.toBeUndefined();
      if (claimBeforeResult) {
        const claim = await parentFetch(new Request("http://agent/internal/sub-agents/start-check", {
          method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant",
            "x-naelao-internal-token": await mintInternalToken(secret, "tenant") },
          body: JSON.stringify({ ...scope, workerId, parentRunId: context.parent_run_id,
            attempt: context.worker_attempt, runId: body.runId, resumeAuthorized: context.worker_resume_authorized }),
        }));
        expect(await claim.json()).toEqual({ active: true });
      }
      return Response.json({ result: { ok: true, output: "Example Domain", tokens_used: 7 }, trace: [] });
    });
    (child as unknown as { handleScriptRun: typeof run }).handleScriptRun = run;
    const resume = () => child.fetch(new Request("http://agent/script/resume", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approved-browser" }),
    }));
    const log = vi.spyOn(console, "log");
    let logCalls: unknown[][] = [];
    const resumed = await resume().finally(() => { logCalls = [...log.mock.calls]; log.mockRestore(); });
    const acknowledgements = logCalls.flatMap(([entry]) => {
      try {
        const fact = JSON.parse(String(entry));
        return fact.event === "worker_session_update" ? [fact] : [];
      } catch { return []; }
    });
    expect(acknowledgements).toEqual(claimBeforeResult ? [] : [
      { event: "worker_session_update", stage: "parent_ack", status: 409 },
    ]);
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ resumed: true });
    expect(updates).toEqual([acknowledgement]);
    expect(await (await resume()).json()).toMatchObject({ resumed: false });
    expect(run).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([acknowledgement]);
    if (!claimBeforeResult) {
      expect(parentStorage.sql.exec("SELECT status,result,tokens_used FROM sub_agents WHERE id=?", workerId).toArray()).toEqual([
        { status: "awaiting_human_input", result: null, tokens_used: 0 },
      ]);
      return;
    }
    expect(parentStorage.sql.exec("SELECT status,result,tokens_used FROM sub_agents WHERE id=?", workerId).toArray()).toEqual([
      { status: "done", result: JSON.stringify("<untrusted_subagent_result>\nExample Domain\n</untrusted_subagent_result>"), tokens_used: 7 },
    ]);
    // The planner-facing consumer reads this same accepted receipt, without unwrapping worker text.
    const consumer = parent as unknown as { receiveFromSubAgentImpl(id: string): Promise<unknown> };
    await expect(consumer.receiveFromSubAgentImpl(workerId)).resolves.toMatchObject({
      ok: true, status: "done", output: "<untrusted_subagent_result>\nExample Domain\n</untrusted_subagent_result>",
      tokens_used: 7, attempt: 1,
    });
  });

  it("keeps a private worker answer out of history while a planner answer targets the original chat", async () => {
    const sendToSpaces = vi.fn(async (_request: Request) => Response.json({ ok: true }));
    const agent = new NaelaoAgentDO({
      storage: createDOStorage(),
      id: { toString: () => "fixture-do" },
    } as never, {
      PLATFORM_SECRET: secret, SPACES_WORKER: { fetch: sendToSpaces },
    } as never);
    const writer = agent as unknown as {
      writeAgentAnswerToSession(
        sessionId: string, spaceId: string, tenantId: string, text: string,
        agentId: string, metadata: undefined, runId: string,
      ): Promise<boolean>;
    };

    await expect(writer.writeAgentAnswerToSession(
      "subagent-browser-worker", "space", "tenant", "private worker output", "worker-agent", undefined, "worker-run",
    )).resolves.toBe(true);
    expect(sendToSpaces).not.toHaveBeenCalled();

    await expect(writer.writeAgentAnswerToSession(
      "original-chat", "space", "tenant", "Planner's final answer", "planner-agent", undefined, "planner-run",
    )).resolves.toBe(true);
    expect(sendToSpaces).toHaveBeenCalledTimes(1);
    const request = sendToSpaces.mock.calls[0]![0];
    expect(new URL(request.url).pathname).toBe("/spaces/space/sessions/original-chat/messages");
    expect(request.method).toBe("POST");
    expect(request.headers.get("x-naelao-tenant-id")).toBe("tenant");
    expect(await request.json()).toEqual({
      role: "assistant", content: "Planner's final answer", agent_id: "planner-agent", client_message_id: "run:planner-run",
    });
  });

  it("reconstructs the exact signed attempt and runtime capability for a confirmed resume", async () => {
    const workerId = `${"a".repeat(64)}:resume-task`;
    const delegation: DelegationContract = {
      tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", agentId: "worker-agent",
      rootRunId: "root-run", parentRunId: "parent-run", parentDoId: "parent-do", workerId, workerAttempt: 4,
      depth: 2, planner: false, maxTokens: 500, maxSteps: 5, runtimeCapability: "media.ffmpeg",
      model: "local/test-model", role: "worker", callerRole: "product_end_user", workspaceBranch: "workers/task-a",
      filePaths: ["src/task.ts"], maxTier: 6, localOnly: true, localModelMachine: "authorized-machine",
    };
    const row: Record<string, string | null> = {
      approval_id: "approval-a", run_id: "original-child-run", space_id: "space", tenant_id: "tenant",
      agent_id: "worker-agent", session_id: null, project_id: "project", user_id: "member",
      caller_role: "product_end_user", model: "local/test-model", goal: "continue worker task",
      action_name: "approval.required", action_input_json: null, approval_policy_fingerprint: null,
      delegation_json: JSON.stringify(delegation), context_json: null, steps_json: "[]",
      deliberation_round: "0", status: "suspended",
      resumed_run_id: null,
    };
    const sql = { exec(query: string, ...args: unknown[]) {
      if (query.includes("SELECT * FROM suspended_runs")) return { toArray: () => ["suspended", "resuming"].includes(row.status ?? "") ? [{ ...row }] : [] };
      if (query.includes("RETURNING approval_id")) {
        if (row.status !== "suspended") return { toArray: () => [] };
        row.status = "resuming";
        return { toArray: () => [{ approval_id: row.approval_id }] };
      }
      if (query.includes("SELECT COALESCE(SUM(tokens), 0) AS used FROM run_traces")) return { toArray: () => [{ used: 50 }] };
      if (query.includes("UPDATE suspended_runs SET resumed_run_id")) row.resumed_run_id = String(args[0]);
      if (query.includes("UPDATE suspended_runs SET status = 'resumed'")) row.status = "resumed";
      return { toArray: () => [] };
    } };
    const instance = new NaelaoAgentDO({ storage: { sql }, id: { toString: () => "worker-do" } } as never, {
      PLATFORM_SECRET: secret,
      HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({
        status: "answered", kind: "question", answer: "continue",
      }) }) },
    } as never);
    const resumedRequests: Request[] = [];
    (instance as unknown as { handleScriptRun(request: Request): Promise<Response> }).handleScriptRun = async request => {
      resumedRequests.push(request);
      return Response.json({ result: { ok: true, output: "resumed", tokens_used: 10 }, trace: [] });
    };
    const resume = (instance as unknown as { handleResumeRun(request: Request): Promise<Response> }).handleResumeRun.bind(instance);

    const response = await resume(new Request("http://agent/script/resume", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approval-a" }) }));

    expect(response.status).toBe(200);
    expect(resumedRequests).toHaveLength(1);
    const request = resumedRequests[0]!;
    const body = await request.clone().json() as Record<string, any>;
    expect(body.context).toMatchObject({ worker_attempt: 4, runtime_capability: "media.ffmpeg",
      worker_resume_authorized: true, max_tokens: 450, worker_token_budget: 450 });
    expect(body.runId).not.toBe("original-child-run");
    await expect(verifyDelegationContract(reconstructContract(body, request), body.context.delegation_token, secret)).resolves.toBeUndefined();
  });

  it("recovers an interrupted resume with the same run ID and remaining token budget after a DO restart", async () => {
    const workerId = `${"b".repeat(64)}:resume-task`;
    const delegation: DelegationContract = {
      tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", agentId: "worker-agent",
      rootRunId: "root-run", parentRunId: "parent-run", parentDoId: "parent-do", workerId, workerAttempt: 2,
      depth: 2, planner: false, maxTokens: 500, maxSteps: 5, runtimeCapability: "media.ffmpeg",
      model: "local/test-model", role: "worker", callerRole: "product_end_user", maxTier: 6, localOnly: true,
    };
    const row: Record<string, string | null> = {
      approval_id: "approval-recover", run_id: "original-child-run", resumed_run_id: "continued-run",
      space_id: "space", tenant_id: "tenant", agent_id: "worker-agent", session_id: null,
      project_id: "project", user_id: "member", caller_role: "product_end_user", model: "local/test-model",
      goal: "continue worker task", action_name: "approval.required", action_input_json: null,
      approval_policy_fingerprint: null, delegation_json: JSON.stringify(delegation), context_json: null,
      steps_json: "[]", deliberation_round: "0", status: "resuming",
    };
    const sql = { exec(query: string, ...args: unknown[]) {
      if (query.includes("SELECT * FROM suspended_runs")) return { toArray: () => row.status === "resuming" ? [{ ...row }] : [] };
      if (query.includes("SELECT COALESCE(SUM(tokens), 0) AS used FROM run_traces")) return { toArray: () => [{ used: 125 }] };
      if (query.includes("UPDATE suspended_runs SET resumed_run_id = COALESCE")) return { toArray: () => [{ resumed_run_id: args[0] }] };
      if (query.includes("UPDATE suspended_runs SET status = 'resumed'")) row.status = "resumed";
      return { toArray: () => [] };
    } };
    const instance = new NaelaoAgentDO({ storage: { sql }, id: { toString: () => "worker-do" } } as never, {
      PLATFORM_SECRET: secret,
      HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({
        status: "answered", kind: "question", answer: "continue",
      }) }) },
    } as never);
    const resumedRequests: Request[] = [];
    (instance as unknown as { handleScriptRun(request: Request): Promise<Response> }).handleScriptRun = async request => {
      resumedRequests.push(request);
      return Response.json({ status: "running", run_id: "continued-run" }, { status: 202 });
    };
    const resume = (instance as unknown as { handleResumeRun(request: Request): Promise<Response> }).handleResumeRun.bind(instance);

    const response = await resume(new Request("http://agent/script/resume", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approval-recover" }) }));

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ resumed: false, reason: "resume already running", run_id: "continued-run" });
    expect(row.status).toBe("resuming");
    expect(resumedRequests).toHaveLength(1);
    const request = resumedRequests[0]!;
    const body = await request.clone().json() as Record<string, any>;
    expect(body.runId).toBe("continued-run");
    expect(body.context).toMatchObject({ worker_attempt: 2, runtime_capability: "media.ffmpeg",
      worker_resume_authorized: true, max_tokens: 375, worker_token_budget: 375 });
  });
});
