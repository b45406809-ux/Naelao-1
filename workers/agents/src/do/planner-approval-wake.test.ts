import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";
import { verifyDelegationContract, type DelegationContract } from "../script-engine/delegation-contract.js";

const secret = "test-signing-key";
const parentDoId = "planner-do";
const workerId = `${"d".repeat(64)}:browser`;
const input = '{"url":"https://example.com"}';
const plannerRunId = "planner-run";
const originalChat = "original-chat";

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

/**
 * Builds a planner DO and a worker DO wired the way the existing approval-resume test wires them:
 * the worker is suspended on a gated action, the HITL stub reports `hitlStatus`, the worker's
 * script execution is a deterministic fixture, and the planner's Spaces binding is a stub that
 * records every publication.
 */
function buildFixture(hitlStatus: "approved" | "denied") {
  const parentStorage = Object.assign(createDOStorage(), { get: async () => undefined });
  const childStorage = createDOStorage();
  const scope = { tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", parentDoId };
  const delegation: DelegationContract = {
    tenantId: "tenant", spaceId: "space", projectId: "project", actorId: "member", agentId: "worker-agent",
    rootRunId: "root-run", parentRunId: plannerRunId, parentDoId, workerId, workerAttempt: 1,
    depth: 2, planner: false, maxTokens: 500, maxSteps: 5, model: "fixture-model",
    role: "worker", callerRole: "product_end_user", maxTier: 5, localOnly: true,
  };
  const sendToSpaces = vi.fn(async (_request: Request) => Response.json({ ok: true }));
  const parent = new NaelaoAgentDO({ storage: parentStorage, id: { toString: () => parentDoId } } as never, {
    PLATFORM_SECRET: secret, SPACES_WORKER: { fetch: sendToSpaces },
  } as never);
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
      status: hitlStatus, kind: "approval", run_id: "paused-run", tool_name: "browser.navigate", tool_input: input,
    }) }) },
  } as never);
  return { parent, child, parentStorage, childStorage, scope, delegation, sendToSpaces, updates, parentFetch };
}

/** Seeds the planner's waiting row and the worker's suspended approval, after each DO's real boot schema. */
async function seedWaitingWorker(f: ReturnType<typeof buildFixture>, chat: boolean | "parked" = false) {
  await f.parent.fetch(new Request("http://agent/fixture-init"));
  await f.child.fetch(new Request("http://agent/fixture-init"));
  f.parentStorage.sql.exec(`INSERT INTO sub_agents (id,parent_run_id,goal,status,configuration_json)
    VALUES (?,?,?,'awaiting_human_input',?)`, workerId, plannerRunId, "Read heading",
    JSON.stringify(chat ? { ...f.scope, chatSessionId: originalChat, plannerAgentId: "planner-agent",
      ...(chat === "parked" ? { callerRole: "product_end_user", plannerModel: "openrouter/z-ai/glm-5.3-flash" } : {}) } : f.scope));
  if (chat === "parked") f.parentStorage.sql.exec(`INSERT INTO run_state (run_id, session_id, status, started_at, updated_at) VALUES (?,?,?,?,?)`, plannerRunId, originalChat, "completed", 1000, 1000);
  f.childStorage.sql.exec(`INSERT INTO suspended_runs (approval_id,run_id,space_id,tenant_id,agent_id,session_id,
    project_id,user_id,caller_role,model,goal,action_name,action_input_json,approval_policy_fingerprint,delegation_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, "approved-browser", "paused-run", f.delegation.spaceId, f.delegation.tenantId,
    f.delegation.agentId, "subagent-browser-worker", f.delegation.projectId, f.delegation.actorId, f.delegation.callerRole,
    f.delegation.model, "Read heading", "browser.navigate", input, "fixture-policy", JSON.stringify(f.delegation), "2026-12-15");
}

/** Planner completion path: the real answer writer, which publishes through the Spaces binding. */
function plannerAnswerWriter(parent: NaelaoAgentDO) {
  const writer = parent as unknown as {
    writeAgentAnswerToSession(
      sessionId: string, spaceId: string, tenantId: string, text: string,
      agentId: string, metadata: undefined, runId: string,
    ): Promise<boolean>;
  };
  return (text: string) => writer.writeAgentAnswerToSession(
    originalChat, "space", "tenant", text, "planner-agent", undefined, plannerRunId,
  );
}

describe("planner approval wake", () => {
  it("publishes one planner answer to the original chat after one approval", async () => {
    const f = buildFixture("approved");
    await seedWaitingWorker(f);

    // Deterministic worker result: the script execution is a fixture; approval, parent claim and
    // result reporting still run through the real handlers and SQLite.
    const run = vi.fn(async (request: Request, options: { approvedActionEvidence?: unknown }) => {
      const body = await request.clone().json() as Record<string, any>;
      const context = body.context;
      expect(options.approvedActionEvidence).toEqual({
        actionName: "browser.navigate", actionInputJson: input, approvalPolicyFingerprint: "fixture-policy",
      });
      await expect(verifyDelegationContract(reconstructContract(body, request), context.delegation_token, secret)).resolves.toBeUndefined();
      const claim = await f.parentFetch(new Request("http://agent/internal/sub-agents/start-check", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant",
          "x-naelao-internal-token": await mintInternalToken(secret, "tenant") },
        body: JSON.stringify({ ...f.scope, workerId, parentRunId: context.parent_run_id,
          attempt: context.worker_attempt, runId: body.runId, resumeAuthorized: context.worker_resume_authorized }),
      }));
      expect(await claim.json()).toEqual({ active: true });
      return Response.json({ result: { ok: true, output: "Example Domain", tokens_used: 7 }, trace: [] });
    });
    (f.child as unknown as { handleScriptRun: typeof run }).handleScriptRun = run;

    const resumed = await f.child.fetch(new Request("http://agent/script/resume", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approved-browser" }),
    }));
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ resumed: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect(f.updates).toEqual([200]);

    // The planner wakes on the accepted worker receipt, then completes its answer once.
    const received = await (f.parent as unknown as { receiveFromSubAgentImpl(id: string): Promise<Record<string, unknown>> })
      .receiveFromSubAgentImpl(workerId);
    expect(received).toMatchObject({ ok: true, status: "done" });

    const publish = plannerAnswerWriter(f.parent);
    await expect(publish("Planner's final answer")).resolves.toBe(true);
    expect(f.sendToSpaces, "one approval must publish exactly once").toHaveBeenCalledTimes(1);
    const request = f.sendToSpaces.mock.calls[0]![0];
    expect(new URL(request.url).pathname).toBe("/spaces/space/sessions/original-chat/messages");
    expect(await request.json()).toMatchObject({ role: "assistant", client_message_id: `run:${plannerRunId}` });

    // Replaying the completion path for the same planner run must not publish again.
    await publish("Planner's final answer");
    expect(f.sendToSpaces, "a repeated completion for the same planner run must not publish again").toHaveBeenCalledTimes(1);
  });

  it("does not publish when the approval was denied", async () => {
    const f = buildFixture("denied");
    await seedWaitingWorker(f);

    const run = vi.fn(async () => Response.json({ result: { ok: true, output: "must not run", tokens_used: 1 }, trace: [] }));
    (f.child as unknown as { handleScriptRun: typeof run }).handleScriptRun = run;

    const resumed = await f.child.fetch(new Request("http://agent/script/resume", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approved-browser" }),
    }));
    expect(await resumed.json()).toMatchObject({ resumed: false, reason: "approval was not granted" });
    expect(run).not.toHaveBeenCalled();
    expect(f.updates).toEqual([]);

    // The planner has no completed worker result to wake on, so its completion path publishes nothing.
    const received = await (f.parent as unknown as { receiveFromSubAgentImpl(id: string): Promise<Record<string, unknown>> })
      .receiveFromSubAgentImpl(workerId);
    expect(received).toMatchObject({ ok: false, status: "awaiting_human_input" });
    expect(f.sendToSpaces, "a denied approval must not publish to the original chat").not.toHaveBeenCalled();
  });

  // D-086: the planner already ended its turn ("waiting on you"), so nothing waits on the receipt.
  async function resumeWith(f: ReturnType<typeof buildFixture>, result: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const run = vi.fn(async (request: Request) => {
      const body = await request.clone().json() as Record<string, any>;
      const context = body.context;
      await f.parentFetch(new Request("http://agent/internal/sub-agents/start-check", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant",
          "x-naelao-internal-token": await mintInternalToken(secret, "tenant") },
        body: JSON.stringify({ ...f.scope, workerId, parentRunId: context.parent_run_id,
          attempt: context.worker_attempt, runId: body.runId, resumeAuthorized: context.worker_resume_authorized }),
      }));
      return Response.json({ result, trace: [], ...extra });
    });
    (f.child as unknown as { handleScriptRun: typeof run }).handleScriptRun = run;
    await f.child.fetch(new Request("http://agent/script/resume", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approved-browser" }),
    }));
  }

  it("publishes the worker receipt to the original chat once when the planner already ended its turn", async () => {
    const f = buildFixture("approved");
    await seedWaitingWorker(f, true);
    await resumeWith(f, { ok: true, output: "Example Domain", tokens_used: 7 });
    expect(f.sendToSpaces).toHaveBeenCalledTimes(1);
    const request = f.sendToSpaces.mock.calls[0]![0];
    expect(new URL(request.url).pathname).toBe("/spaces/space/sessions/original-chat/messages");
    const body = await request.json() as Record<string, any>;
    expect(body).toMatchObject({ role: "assistant", agent_id: "planner-agent", client_message_id: `run:${plannerRunId}:worker:${workerId}:a1` });
    expect(body.content).toContain("Example Domain");
    // The planner's own answer key is untouched, so the earlier "waiting on you" message and this receipt coexist.
    expect(body.client_message_id).not.toBe(`run:${plannerRunId}`);
  });

  it("publishes a failure notice when the approved step ran but the worker failed", async () => {
    const f = buildFixture("approved");
    await seedWaitingWorker(f, true);
    await resumeWith(f, { ok: false, error: "browser crashed", tokens_used: 3 });
    expect(f.sendToSpaces).toHaveBeenCalledTimes(1);
    expect((await f.sendToSpaces.mock.calls[0]![0].json() as Record<string, any>).content).toContain("did not finish: browser crashed");
  });

  it("says so in the chat when the approved step ran and the worker now waits on a second approval", async () => {
    const f = buildFixture("approved");
    await seedWaitingWorker(f, true);
    await resumeWith(f, { ok: false, tokens_used: 3 }, { pending_approval: { approval_id: "second" } });
    expect(f.sendToSpaces).toHaveBeenCalledTimes(1);
    expect((await f.sendToSpaces.mock.calls[0]![0].json() as Record<string, any>).content).toContain("waiting for you again");
  });

  it("does not publish while the planner run is still live (it answers itself)", async () => {
    const f = buildFixture("approved");
    await seedWaitingWorker(f, true);
    (f.parent as unknown as { liveRuns: Map<string, unknown> }).liveRuns.set(plannerRunId, { steps: [], updatedAt: Date.now() });
    await resumeWith(f, { ok: true, output: "Example Domain", tokens_used: 7 });
    expect(f.sendToSpaces).not.toHaveBeenCalled();
  });

  it("does not publish when the approval was denied", async () => {
    const f = buildFixture("denied");
    await seedWaitingWorker(f, true);
    await resumeWith(f, { ok: true, output: "must not run", tokens_used: 1 });
    expect(f.sendToSpaces).not.toHaveBeenCalled();
  });

  describe("parked planner continuation (D07.P14.d)", () => {
    function spyRuns(f: ReturnType<typeof buildFixture>, status = 200, body: unknown = {}) {
      const calls: Array<Record<string, any> & { headers: Headers }> = [];
      (f.parent as unknown as { handleScriptRunWithAllowance: (r: Request) => Promise<Response> }).handleScriptRunWithAllowance = async (r: Request) => {
        calls.push({ ...(await r.json() as Record<string, any>), headers: r.headers });
        return Response.json(body, { status });
      };
      return calls;
    }
    const settle = () => new Promise((r) => setTimeout(r, 20));

    it("starts one planner run in the same chat with the result and posts no receipt", async () => {
      const f = buildFixture("approved");
      await seedWaitingWorker(f, "parked");
      const calls = spyRuns(f);
      await resumeWith(f, { ok: true, output: "Example Domain", tokens_used: 7 });
      await settle();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ sessionId: originalChat, agentId: "planner-agent", userId: "member", model: "openrouter/z-ai/glm-5.3-flash",
        context: { trigger: "parked_continuation", parked_parent_run_id: plannerRunId } });
      expect(calls[0]!.goal).toContain("Example Domain");
      expect(calls[0]!.headers.get("x-naelao-role")).toBe("product_end_user");
      expect(f.sendToSpaces).not.toHaveBeenCalled();
    });

    it("falls back to the receipt when a newer run started in the same session", async () => {
      const f = buildFixture("approved");
      await seedWaitingWorker(f, "parked");
      f.parentStorage.sql.exec(`INSERT INTO run_state (run_id, session_id, status, started_at, updated_at) VALUES ('newer', ?, 'completed', 2000, 2000)`, originalChat);
      const calls = spyRuns(f);
      await resumeWith(f, { ok: true, output: "Example Domain", tokens_used: 7 });
      await settle();
      expect(calls).toHaveLength(0);
      expect(f.sendToSpaces).toHaveBeenCalledTimes(1);
    });

    it("a run in another session does not supersede the parked run", async () => {
      const f = buildFixture("approved");
      await seedWaitingWorker(f, "parked");
      f.parentStorage.sql.exec(`INSERT INTO run_state (run_id, session_id, status, started_at, updated_at) VALUES ('heartbeat', 'other-session', 'completed', 2000, 2000)`);
      const calls = spyRuns(f);
      await resumeWith(f, { ok: true, output: "Example Domain", tokens_used: 7 });
      await settle();
      expect(calls).toHaveLength(1);
    });

    it("tells the chat when the continuation is refused (unfunded)", async () => {
      const f = buildFixture("approved");
      await seedWaitingWorker(f, "parked");
      spyRuns(f, 402, { message: "Not enough balance to continue" });
      await resumeWith(f, { ok: true, output: "Example Domain", tokens_used: 7 });
      await settle();
      expect(f.sendToSpaces).toHaveBeenCalledTimes(1);
      expect((await f.sendToSpaces.mock.calls[0]![0].json() as Record<string, any>).content).toContain("Not enough balance to continue");
    });
  });
});
