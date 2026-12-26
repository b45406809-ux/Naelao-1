import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";
import { goalPlanner } from "../script-engine/prebuilt/goal-planner.js";

const tasks = [{ id: "t1", title: "Check prices", subtask_spec: "Check them", assigned_role: "researcher" }];

describe("background goals", () => {
  it("returns at once when asked, without running a worker in this turn", async () => {
    const started: unknown[] = [];
    const result = await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "Prices", tasks, background: true },
      { env: { startBackgroundGoal: async (objective: string) => { started.push(objective); return "bg-1"; } } } as never) as { status: string; goal_id: string };
    expect(result).toMatchObject({ status: "started", goal_id: "bg-1" });
    expect(started).toEqual(["Prices"]);
  });

  it("runs the plan as its own turn and says so when it cannot start", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const written: string[] = [];
    const self = {
      inheritedPayerFields: (parent: unknown, model: string) => parent ? { model, openRouterCapabilityEvidence: parent } : {},
      handleScriptRunWithAllowance: async (request: Request) => { sent.push(await request.json() as Record<string, unknown>); return new Response("{}", { status: 402 }); },
      writeAgentAnswerToSession: async (_s: string, _sp: string, _t: string, text: string) => { written.push(text); },
    };
    const run = (NaelaoAgentDO.prototype as unknown as { runBackgroundGoal(input: unknown): Promise<void> }).runBackgroundGoal;
    await run.call(self, { goalId: "bg-1", objective: "Prices", tasks, spaceId: "s", agentId: "a", tenantId: "t", userId: "u", callerRole: "editor", sessionId: "c", env: { openRouterPayerEvidence: { payer: "platform" } } });
    expect(sent[0]).toMatchObject({ runId: "bg-1", sessionId: "c", context: { trigger: "background_goal" }, openRouterCapabilityEvidence: { payer: "platform" } });
    expect(String(sent[0]!["goal"])).toContain("Check prices");
    expect(written).toEqual(["The background goal could not run: status 402"]);
  });
});
