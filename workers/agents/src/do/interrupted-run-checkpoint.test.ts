import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

describe("interrupted run checkpoint", () => {
  it("persists completed steps, caller role and platform payer evidence for continuation", async () => {
    const storage = createDOStorage();
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" } } as never,
      { PLATFORM_SECRET: "test-secret" } as never);
    (agent as unknown as { ensureInit(): void }).ensureInit();
    const persist = (agent as unknown as { persistInterruptedRun(input: Record<string, unknown>): void }).persistInterruptedRun.bind(agent);
    persist({
      runId: "run-original", spaceId: "space-a", tenantId: "tenant-a", agentId: "agent-a", sessionId: "session-a",
      projectId: "project-a", userId: "user-a", callerRole: "owner", model: "openrouter/example/model",
      goal: "create and verify", reason: "reasoner gateway error 502: synthetic gateway unavailable", deliberationRound: 1,
      steps: [{ name: "project.create", params: { name: "Q3" }, ok: true, output: { id: "p-1" } },
        { name: "project.verify", params: { id: "p-1" }, ok: false, error: "timeout" }],
      payerEvidence: { payer: "platform", model: "openrouter/example/model", payerPlan: "free" },
    });

    const row = storage.sql.exec("SELECT * FROM interrupted_runs WHERE run_id='run-original'").toArray()[0] as Record<string, unknown>;
    expect(row).toMatchObject({ status: "open", caller_role: "owner", project_id: "project-a", user_id: "user-a", deliberation_round: 1 });
    expect(JSON.parse(String(row.steps_json))).toEqual([
      { name: "project.create", params: { name: "Q3" }, ok: true, output: { id: "p-1" } },
      { name: "project.verify", params: { id: "p-1" }, ok: false, error: "timeout" },
    ]);
    expect(JSON.parse(String(row.payer_evidence_json))).toMatchObject({ payer: "platform", model: "openrouter/example/model" });

    const get = (agent as unknown as { handleGetInterruptedRun(sessionId: string): Response }).handleGetInterruptedRun.bind(agent);
    const visible = await (await get("session-a")).json() as { interrupted: Record<string, unknown> };
    expect(visible.interrupted).toMatchObject({
      run_id: "run-original", steps_completed: 2, failure_kind: "rate_limited", clears_on_its_own: true,
      explanation: "Too many requests in a short window. This clears by itself within minutes.",
    });
  });

  it("claims continuation once and re-enters with the original ledger key and completed steps", async () => {
    const storage = createDOStorage();
    const background: Promise<unknown>[] = [];
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" }, waitUntil: (p: Promise<unknown>) => background.push(p) } as never,
      { PLATFORM_SECRET: "test-secret" } as never);
    (agent as unknown as { ensureInit(): void }).ensureInit();
    const persist = (agent as unknown as { persistInterruptedRun(input: Record<string, unknown>): void }).persistInterruptedRun.bind(agent);
    persist({ runId: "run-original", spaceId: "space-a", tenantId: "tenant-a", agentId: "agent-a", sessionId: "session-a",
      callerRole: "owner", model: "openrouter/example/model", goal: "send one message", reason: "provider unavailable",
      steps: [{ name: "mail.send", params: { to: "test@example.com" }, ok: true, output: { id: "m-1" } }] });
    let dispatched = 0;
    let resumed: { ledgerKey?: string; resumeSteps?: Array<{ name: string; ok: boolean }> } | undefined;
    (agent as unknown as { handleScriptRun: (...args: unknown[]) => Promise<Response> }).handleScriptRun = async (_request, continuation) => {
      dispatched++;
      resumed = continuation as typeof resumed;
      return Response.json({ ok: true });
    };
    const continueRun = (agent as unknown as { handleContinueInterruptedRun(request: Request): Promise<Response> }).handleContinueInterruptedRun.bind(agent);
    const makeRequest = () => new Request("http://agent/script/continue", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ runId: "run-original", action: "continue" }) });
    const [first, second] = await Promise.all([continueRun(makeRequest()), continueRun(makeRequest())]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(dispatched).toBe(1);
    expect(resumed).toMatchObject({ ledgerKey: "run-original", resumeSteps: [{ name: "mail.send", ok: true }] });
    await Promise.all(background);
    expect(storage.sql.exec("SELECT status,continued_run_id FROM interrupted_runs WHERE run_id='run-original'").toArray()[0])
      .toMatchObject({ status: "continued" });
  });

  it("recovers only completed step boundaries after a DO instance is reconstructed", () => {
    const storage = createDOStorage();
    const makeAgent = () => new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" } } as never,
      { PLATFORM_SECRET: "test-secret" } as never);
    const first = makeAgent();
    (first as unknown as { ensureInit(): void }).ensureInit();
    const open = (first as unknown as { openDurableRun(runId: string, sessionId: string): void }).openDurableRun.bind(first);
    const report = (first as unknown as { buildLiveProgressReporter(runId: string, sessionId: string): (step: Record<string, unknown>) => void })
      .buildLiveProgressReporter.bind(first);
    open("run-evicted", "session-a");
    const progress = report("run-evicted", "session-a");
    progress({ phase: "run", name: "mail.send", ok: true, duration_ms: 1, params: { to: "test@example.com" }, output: { id: "m-1" } });
    progress({ phase: "reason", name: "Bash", partial: true, message: "I found the project workspace." });
    progress({ phase: "reason", name: "Bash", duration_ms: 10, message: "I found the project workspace." });
    progress({ phase: "run", name: "crm.update", partial: true, params: { id: "c-1" } });

    const restarted = makeAgent();
    (restarted as unknown as { ensureInit(): void }).ensureInit();
    const read = (restarted as unknown as { readDurableRun(runId: string): { steps: Array<{ name?: string; ok?: boolean }> } | null }).readDurableRun.bind(restarted);
    const recovered = read("run-evicted");
    expect(recovered?.steps.some(step => step.name === "mail.send" && step.ok === true)).toBe(true);
    expect(recovered?.steps.some(step => step.name === "Bash" && step.message === "I found the project workspace.")).toBe(true);
    const pending = recovered?.steps.find(step => step.name === "crm.update");
    expect(pending?.ok).not.toBe(true);
    expect(recovered?.steps.filter(step => typeof step.ok === "boolean").map(step => step.name)).toEqual(["mail.send"]);
  });
});
