import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";
import { goalPlanner } from "../script-engine/prebuilt/goal-planner.js";
import { isLongPlan } from "../script-engine/background-goal.js";

const tasks = [{ id: "t1", title: "Check prices", subtask_spec: "Check them", assigned_role: "researcher" }];

describe("background goals", () => {
  it("returns at once when asked, without running a worker in this turn", async () => {
    const started: unknown[] = [];
    const result = await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "Prices", tasks, background: true },
      { env: { startBackgroundGoal: async (objective: string) => { started.push(objective); return "bg-1"; } } } as never) as { status: string; goal_id: string };
    expect(result).toMatchObject({ status: "started", goal_id: "bg-1" });
    expect(started).toEqual(["Prices"]);
  });

  it("moves a long plan to the background unasked, only when nobody is waiting for the reply", async () => {
    const chain = [0, 1, 2].map((i) => ({ ...tasks[0]!, id: `t${i}`, dependencies: i ? [`t${i - 1}`] : [] }));
    const run = (args: Record<string, unknown>, backgroundLongPlans: boolean) => {
      const started: string[] = [];
      return goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "Prices", tasks: chain, ...args },
        { env: { backgroundLongPlans, startBackgroundGoal: async (objective: string) => { started.push(objective); return "bg-1"; } } } as never)
        .then(() => started.length, () => started.length);
    };
    expect(await run({}, true)).toBe(1);
    expect(await run({ background: false }, true)).toBe(0);
    expect(await run({}, false)).toBe(0);
    expect(isLongPlan(chain.slice(0, 2))).toBe(false);
    expect(isLongPlan(Array.from({ length: 8 }, (_, i) => ({ id: `${i}` })))).toBe(false);
    expect(isLongPlan(Array.from({ length: 9 }, (_, i) => ({ id: `${i}` })))).toBe(true);
  });

  it("runs the plan as its own turn and says so when it cannot start", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const written: string[] = [];
    const stored = new Map<string, unknown>();
    const self = {
      ctx: { storage: { put: async (k: string, v: unknown) => { stored.set(k, v); }, delete: async (k: string) => stored.delete(k) } },
      rescheduleAgentAlarm: async () => {},
      inheritedPayerFields: (parent: unknown, model: string) => parent ? { model, openRouterCapabilityEvidence: parent } : {},
      handleScriptRunWithAllowance: async (request: Request) => { sent.push(await request.json() as Record<string, unknown>); return new Response("{}", { status: 402 }); },
      writeAgentAnswerToSession: async (_s: string, _sp: string, _t: string, text: string) => { written.push(text); },
    };
    const run = (NaelaoAgentDO.prototype as unknown as { runBackgroundGoal(input: unknown): Promise<void> }).runBackgroundGoal;
    await run.call(self, { goalId: "bg-1", objective: "Prices", tasks, spaceId: "s", agentId: "a", tenantId: "t", userId: "u", callerRole: "editor", sessionId: "c", env: { openRouterPayerEvidence: { payer: "platform" } } });
    expect(sent[0]).toMatchObject({ runId: "bg-1", sessionId: "c", context: { trigger: "background_goal" }, openRouterCapabilityEvidence: { payer: "platform" } });
    expect(String(sent[0]!["goal"])).toContain("Check prices");
    expect(written).toEqual(["The background goal could not run: status 402"]);
    expect(stored.size).toBe(0);
  });

  it("reports a goal cut off by a restart once, and leaves a running one alone", async () => {
    const goal = (goalId: string) => ({ goalId, objective: "Prices", spaceId: "s", agentId: "a", tenantId: "t", userId: "u", callerRole: "editor", sessionId: "c" });
    const stored = new Map<string, unknown>([["background-goal:old", goal("old")], ["background-goal:live", goal("live")]]);
    const written: string[] = [];
    const self = {
      backgroundGoals: new Set(["live"]),
      ctx: { storage: { list: async () => new Map(stored), delete: async (k: string) => stored.delete(k) } },
      writeAgentAnswerToSession: async (_s: string, _sp: string, _t: string, text: string) => { written.push(text); },
    };
    const report = (NaelaoAgentDO.prototype as unknown as { reportInterruptedBackgroundGoals(): Promise<void> }).reportInterruptedBackgroundGoals;
    await report.call(self);
    await report.call(self);
    expect(written).toEqual([expect.stringContaining("interrupted by a restart")]);
    expect([...stored.keys()]).toEqual(["background-goal:live"]);
  });
});
