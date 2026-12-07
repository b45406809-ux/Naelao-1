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
      goal: "create and verify", reason: "provider unavailable", deliberationRound: 1,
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
    expect(visible.interrupted).toMatchObject({ run_id: "run-original", steps_completed: 2 });
  });
});
