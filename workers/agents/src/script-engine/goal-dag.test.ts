import { describe, expect, it, vi } from "vitest";
import { executeGoalDag, MAX_GOAL_ROUTING_ADJUSTMENTS, type GoalDagHost, type GoalDagJournal } from "./goal-dag.js";
import { COORDINATION_PATTERNS, goalPlanner, taskCommunicationRecipients, validateGoalDag, type GoalTask } from "./prebuilt/goal-planner.js";
import { MAX_SUB_AGENT_BUDGET_TOKENS } from "./sub-agent-output.js";
import { GOAL_EXPANSION_OUTPUT_KEY } from "./goal-expansion.js";
const task = (id: string, dependencies: string[] = []): GoalTask => ({ id, dependencies, title: id, subtask_spec: `do ${id}`, assigned_role: "schema-validator", file_paths: [`src/${id}.ts`], budget_tokens: 1800 });
function fixture(initial?: GoalDagJournal) {
  let saved = initial;
  const host: GoalDagHost = { concurrency: 4, taskBlackboardEnabled: true, workerId: id => `worker:${id}`,
    load: async () => saved && structuredClone(saved), save: async journal => { saved = structuredClone(journal); },
    publish: vi.fn(async () => undefined), recover: vi.fn(async () => undefined),
    launch: vi.fn(async (_task, id) => ({ id, ok: true })),
  };
  return { host, snapshot: () => saved! };
}
describe("durable goal DAG", () => {
  it("selects one worker for a chain and preserves the host ceiling for independent work", async () => {
    const sequential = fixture();
    const chain = await executeGoalDag([task("a"), task("b", ["a"]), task("c", ["b"])], sequential.host);
    expect(chain.routing).toEqual({ mode: "sequential", taskCount: 3, selectedConcurrency: 1, hostConcurrencyCeiling: 4 });

    const parallel = fixture();
    const graph = await executeGoalDag([task("a"), task("b"), task("c", ["a"])], parallel.host);
    expect(graph.routing).toEqual({ mode: "parallel", taskCount: 3, selectedConcurrency: 3, hostConcurrencyCeiling: 4 });
  });
  it("recovers a completed approval-held worker once on explicit goal re-entry without dispatching it again", async () => {
    const f = fixture();
    f.host.taskBlackboardEnabled = false;
    f.host.launch = vi.fn(async (_task, id) => ({ id, ok: false, status: "awaiting_human_input" }));
    const held = await executeGoalDag([task("a")], f.host);
    expect(held.tasks.a).toMatchObject({ status: "needs_review", result: { status: "awaiting_human_input" } });
    f.host.recover = vi.fn(async id => ({ id, ok: true, output: "approved result" }));
    f.host.verify = vi.fn(async () => ({ outcome: "passed" as const, reason: "verified" }));
    const resumed = await executeGoalDag([task("a")], f.host);
    expect(resumed.tasks.a).toMatchObject({ status: "completed", result: { output: "approved result" } });
    expect(f.snapshot().tasks.a?.status).toBe("completed");
    await executeGoalDag([task("a")], f.host);
    expect(f.host.recover).toHaveBeenCalledExactlyOnceWith("worker:a");
    expect(f.host.verify).toHaveBeenCalledTimes(1);
    expect(f.host.launch).toHaveBeenCalledTimes(1);
  });
  it.each([
    undefined,
    { id: "worker:other", ok: true, status: "done" },
    { id: "worker:a", ok: false, status: "awaiting_human_input" },
  ])("preserves an approval hold without a matching successful receipt: %j", async receipt => {
    const f = fixture({ tasks: { a: { status: "needs_review", workerId: "worker:a",
      result: { id: "worker:a", ok: false, status: "awaiting_human_input" },
    } } });
    f.host.recover = vi.fn(async () => receipt);
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.tasks.a).toMatchObject({ status: "needs_review", result: { status: "awaiting_human_input" } });
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("keeps recovered work under review when the required verification cannot confirm it", async () => {
    const f = fixture({ verificationRequired: true, tasks: { a: { status: "needs_review", workerId: "worker:a",
      result: { id: "worker:a", ok: false, status: "awaiting_human_input" },
    } } });
    f.host.recover = vi.fn(async id => ({ id, ok: true, status: "done" }));
    f.host.verify = vi.fn(async () => ({ outcome: "uncertain" as const, reason: "missing evidence" }));
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.tasks.a).toMatchObject({ status: "needs_review", verification: { outcome: "uncertain" } });
    await executeGoalDag([task("a")], f.host);
    expect(f.host.recover).toHaveBeenCalledTimes(1);
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("recomputes the topology ceiling from current host policy on resume", async () => {
    const resumed = fixture({ routing: { mode: "parallel", taskCount: 2, selectedConcurrency: 4, hostConcurrencyCeiling: 4 }, tasks: { a: { status: "pending", workerId: "worker:a" }, b: { status: "pending", workerId: "worker:b" } } });
    resumed.host.concurrency = 1;
    const result = await executeGoalDag([task("a"), task("b")], resumed.host);
    expect(result.routing).toEqual({ mode: "parallel", taskCount: 2, selectedConcurrency: 1, hostConcurrencyCeiling: 1 });
  });
  it("preserves a bounded routing history when resuming a completed graph", async () => {
    const adjustments = Array.from({ length: MAX_GOAL_ROUTING_ADJUSTMENTS + 8 }, (_, index) => ({
      fromConcurrency: index === 0 ? null : 1,
      toConcurrency: 1,
      reason: index === 0 ? "initial_probe" as const : "verified_progress" as const,
      at: index + 1,
      ...(index > 0 ? { taskId: "a", taskOutcome: "completed" as const, verificationOutcome: "not_required" as const } : {}),
    }));
    const resumed = fixture({
      routing: { mode: "parallel", taskCount: 2, selectedConcurrency: 1, hostConcurrencyCeiling: 4,
        policy: "progressive-v1", adjustmentReason: "verified_progress", adjustments },
      tasks: {
        a: { status: "completed", workerId: "worker:a", result: { id: "worker:a", ok: true } },
        b: { status: "completed", workerId: "worker:b", result: { id: "worker:b", ok: true } },
      },
    });
    resumed.host.adaptiveConcurrency = true;
    const result = await executeGoalDag([task("a"), task("b")], resumed.host);
    expect(result.routing?.adjustments).toHaveLength(MAX_GOAL_ROUTING_ADJUSTMENTS);
    expect(result.routing?.adjustments?.at(-1)?.at).toBe(MAX_GOAL_ROUTING_ADJUSTMENTS + 8);
  });
  it("expands after successful progress and contracts future dispatch after a failure", async () => {
    const f = fixture();
    f.host.adaptiveConcurrency = true;
    f.host.verify = vi.fn(async () => ({ outcome: "passed" as const, reason: "verification passed" }));
    const resolvers = new Map<string, (result: { id: string; ok: boolean; error?: string }) => void>();
    f.host.launch = vi.fn((_task, id) => new Promise(resolve => { resolvers.set(id, resolve); }));
    const run = executeGoalDag([task("a"), task("b"), task("c"), task("d")], f.host);
    await vi.waitFor(() => expect([...resolvers.keys()]).toEqual(["worker:a"]));
    resolvers.get("worker:a")!({ id: "worker:a", ok: true });
    await vi.waitFor(() => expect(resolvers.size).toBe(3));
    expect(f.snapshot().routing).toMatchObject({ selectedConcurrency: 2, adjustmentReason: "verified_progress" });
    expect(f.snapshot().routing?.adjustments).toContainEqual(expect.objectContaining({
      fromConcurrency: 1, toConcurrency: 2, reason: "verified_progress", taskId: "a",
      taskOutcome: "completed", verificationOutcome: "passed",
    }));
    resolvers.get("worker:b")!({ id: "worker:b", ok: false, error: "worker_failed" });
    await vi.waitFor(() => expect(f.snapshot().routing).toMatchObject({ selectedConcurrency: 1, adjustmentReason: "failure_or_review" }));
    expect(f.snapshot().routing?.adjustments).toContainEqual(expect.objectContaining({
      fromConcurrency: 2, toConcurrency: 1, reason: "failure_or_review", taskId: "b",
      taskOutcome: "failed", verificationOutcome: "not_required",
    }));
    expect(resolvers.has("worker:d")).toBe(false);
    resolvers.get("worker:c")!({ id: "worker:c", ok: true });
    await vi.waitFor(() => expect(resolvers.has("worker:d")).toBe(true));
    resolvers.get("worker:d")!({ id: "worker:d", ok: true });
    const result = await run;
    expect(result.routing?.hostConcurrencyCeiling).toBe(4);
    expect(result.routing?.selectedConcurrency).toBeLessThanOrEqual(4);
    expect(result.routing?.policy).toBe("progressive-v1");
  });
  it("fails closed without host evidence when verification is required", async () => {
    const f = fixture(); f.host.verificationRequired = true;
    const result = await executeGoalDag([{ ...task("a"), acceptance_criteria: ["verified"] }, task("b", ["a"])], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(result.tasks.b?.status).toBe("blocked");
    expect(f.host.launch.mock.calls.map(([t]) => t.id)).toEqual(["a"]);
  });
  it("holds a task whose referenced Project decision is stale before worker dispatch", async () => {
    const f = fixture();
    f.host.validateTaskDecisions = vi.fn(async () => ({ ok: false as const, reason: "decision_revision_changed:decision-1" }));
    const linked = { ...task("a"), decision_refs: [{ id: "decision-1", revision: 3 }] };
    const result = await executeGoalDag([linked], f.host);
    expect(result.tasks.a).toMatchObject({ status: "needs_review", decisionReviewReason: "decision_revision_changed:decision-1" });
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("moves completed work to review when its pinned Project decision becomes stale on resume", async () => {
    const f = fixture({ tasks: { a: { status: "completed", workerId: "worker:a", result: { id: "worker:a", ok: true } } } });
    f.host.validateTaskDecisions = vi.fn(async () => ({ ok: false as const, reason: "workspace_revision_stale:decision-1" }));
    const result = await executeGoalDag([{ ...task("a"), decision_refs: [{ id: "decision-1", revision: 3 }] }], f.host);
    expect(result.tasks.a).toMatchObject({ status: "needs_review", decisionReviewReason: "workspace_revision_stale:decision-1" });
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("holds a successful worker result when its Project decision changes during execution", async () => {
    const f = fixture();
    let validations = 0;
    f.host.validateTaskDecisions = vi.fn(async () => ++validations < 4
      ? { ok: true as const }
      : { ok: false as const, reason: "decision_revision_changed:decision-1" });
    f.host.verify = vi.fn(async () => ({ outcome: "passed" as const, reason: "evidence passed" }));
    const result = await executeGoalDag([{ ...task("a"), decision_refs: [{ id: "decision-1", revision: 3 }] }], f.host);
    expect(result.tasks.a).toMatchObject({ status: "needs_review", decisionReviewReason: "decision_revision_changed:decision-1" });
    expect(f.host.verify).not.toHaveBeenCalled();
  });
  it("allows a dependent only after host evidence passes each criterion", async () => {
    const f = fixture(); f.host.verificationRequired = true;
    f.host.collectEvidence = vi.fn(async t => (t.acceptance_criteria ?? []).map(criterion => ({ criterion, source: "host_check" as const, outcome: "passed" as const, reference: "check:1" })));
    const result = await executeGoalDag([{ ...task("a"), acceptance_criteria: ["verified"] }], f.host);
    expect(result.tasks.a?.status).toBe("completed");
    expect(f.host.collectEvidence).toHaveBeenCalledOnce();
  });
  it("persists verification before invoking it and waits for acceptance before dispatching a dependent", async () => {
    const f = fixture();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const verifying = new Promise<void>(resolve => { started = resolve; });
    f.host.verify = vi.fn(async t => {
      if (t.id === "a") { expect(f.snapshot().tasks.a?.status).toBe("verifying"); started(); await gate; }
      return { outcome: "passed" as const, reason: "independent evidence" };
    });
    const run = executeGoalDag([task("a"), task("b", ["a"])], f.host);
    await verifying;
    expect(f.host.launch.mock.calls.map(([t]) => t.id)).toEqual(["a"]);
    release();
    const result = await run;
    expect(result.tasks.b?.status).toBe("completed");
    expect(f.host.launch.mock.calls.map(([t]) => t.id)).toEqual(["a", "b"]);
  });
  it.each(["awaiting_planner_input", "awaiting_human_input", "outcome_uncertain"])("does not retry or fix a recovered worker in %s", async status => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "running", workerId: "worker:a" }, b: { status: "pending", workerId: "worker:b" } } });
    f.host.recover = vi.fn(async id => ({ id, ok: false, status }));
    f.host.fix = vi.fn(async (_task, id) => ({ id, ok: true }));
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(result.tasks.b?.status).toBe("blocked");
    expect(f.host.fix).not.toHaveBeenCalled();
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("accepts bounded task acceptance criteria and rejects invalid criteria", () => {
    expect(() => validateGoalDag([{ ...task("a"), acceptance_criteria: ["Tests pass", "Cite sources"] }])).not.toThrow();
    for (const acceptance_criteria of [[], [""], ["x".repeat(501)], Array(9).fill("criterion"), [42]]) {
      expect(() => validateGoalDag([{ ...task("a"), acceptance_criteria } as GoalTask])).toThrow("invalid acceptance_criteria");
    }
  });
  it("accepts only bounded exact Project decision references", () => {
    expect(() => validateGoalDag([{ ...task("a"), decision_refs: [{ id: "decision-1", revision: 2 }] }])).not.toThrow();
    for (const decision_refs of [Array(5).fill({ id: "d", revision: 1 }), [{ id: "bad/id", revision: 1 }], [{ id: "d", revision: 0 }], [{ id: "d", revision: 1 }, { id: "d", revision: 2 }]]) {
      expect(() => validateGoalDag([{ ...task("a"), decision_refs } as GoalTask])).toThrow("invalid decision_refs");
    }
  });
  it("permits bounded, directed peer communication without adding DAG dependencies", () => {
    const tasks: GoalTask[] = [
      task("inspect"),
      { ...task("review", ["inspect"]), communication_recipients: ["summarize"] },
      task("summarize"),
    ];
    expect(() => validateGoalDag(tasks)).not.toThrow();
    expect(tasks[1]?.dependencies).toEqual(["inspect"]);
    expect(taskCommunicationRecipients("inspect", tasks)).toEqual(["review"]);
    expect(taskCommunicationRecipients("review", tasks)).toEqual(["summarize"]);
    expect(taskCommunicationRecipients("summarize", tasks)).toEqual([]);
    for (const communication_recipients of [["review"], ["missing"], Array(9).fill("summarize"), ["summarize", "summarize"], [42]]) {
      expect(() => validateGoalDag([
        task("inspect"),
        { ...task("review"), communication_recipients } as GoalTask,
        task("summarize"),
      ])).toThrow("invalid communication_recipients");
    }
  });
  it("publishes completion to an explicitly granted peer without making it a dependency", async () => {
    const f = fixture();
    const tasks: GoalTask[] = [
      { ...task("source"), communication_recipients: ["peer"] },
      task("dependent", ["source"]),
      task("peer"),
    ];
    const result = await executeGoalDag(tasks, f.host);
    expect(tasks[2]?.dependencies).toEqual([]);
    expect(result.messages).toContainEqual(
      expect.objectContaining({
        id: "completion:source",
        sender: "worker:source",
        recipients: ["worker:dependent", "worker:peer"],
      })
    );
  });
  it("wakes a peer recipient only after its sender has finished and published the durable message", async () => {
    const f = fixture();
    f.host.concurrency = 3;
    let finishSender!: () => void;
    let senderStarted!: () => void;
    const senderGate = new Promise<void>(resolve => { finishSender = resolve; });
    const senderStartedGate = new Promise<void>(resolve => { senderStarted = resolve; });
    let completionPublished = false;
    const order: string[] = [];
    f.host.publish = vi.fn(async (item, state) => { if (item.id === "sender" && state.status === "completed") completionPublished = true; });
    f.host.launch = vi.fn(async (item, id) => {
      order.push(item.id);
      if (item.id === "sender") { senderStarted(); await senderGate; return { id, ok: true, output: "finding" }; }
      if (item.id === "recipient") expect(completionPublished).toBe(true);
      return { id, ok: true };
    });
    const tasks = [{ ...task("sender"), communication_recipients: ["recipient"] }, task("independent"), task("recipient")];
    const run = executeGoalDag(tasks, f.host);
    await senderStartedGate;
    await Promise.resolve();
    expect(order).not.toContain("recipient");
    finishSender();
    const result = await run;
    expect(order).toContain("recipient");
    expect(result.tasks.recipient?.status).toBe("completed");
    expect(tasks[2]?.dependencies).toEqual([]);
  });
  it("blocks dependent work when verification fails and does not run a worker-failure fixer", async () => {
    const f = fixture(); f.host.fixerEnabled = true;
    f.host.verify = vi.fn(async () => ({ outcome: "failed" as const, reason: "missing evidence" }));
    f.host.fix = vi.fn(async (_task, id) => ({ id, ok: true }));
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a).toMatchObject({ status: "failed", verification: { outcome: "failed" } });
    expect(result.tasks.b?.status).toBe("blocked");
    expect(f.host.fix).not.toHaveBeenCalled();
    expect(result.escalations?.[0]?.detail).toBe("missing evidence");
    expect(result.escalations?.[0]).toMatchObject({ reason: "verification_failed", nextAction: "review_verification" });
  });
  it("requires review when verification was interrupted", async () => {
    const f = fixture({ tasks: { a: { status: "verifying", workerId: "worker:a", result: { id: "worker:a", ok: true } }, b: { status: "pending", workerId: "worker:b" } } });
    f.host.verify = vi.fn(async () => ({ outcome: "passed" as const, reason: "verified" }));
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(result.tasks.b?.status).toBe("blocked");
    expect(result.escalations?.[0]).toMatchObject({ reason: "verification_uncertain", nextAction: "review_verification" });
    expect(f.host.verify).not.toHaveBeenCalled();
  });
  it("records shadow assessments without blocking dependencies and does not repeat them on resume", async () => {
    const f = fixture();
    f.host.observeVerification = vi.fn(async () => ({ outcome: "failed" as const, reason: "needs review" }));
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a).toMatchObject({ status: "completed", shadowVerification: { outcome: "failed" } });
    expect(result.tasks.b?.status).toBe("completed");
    const resumed = fixture(f.snapshot());
    resumed.host.observeVerification = vi.fn(async () => ({ outcome: "uncertain" as const, reason: "review" }));
    await executeGoalDag([task("a"), task("b", ["a"])], resumed.host);
    expect(resumed.host.observeVerification).not.toHaveBeenCalled();
  });
  it("exposes versioned coordination patterns as advisory, valid task graphs", async () => {
    const result = await goalPlanner.operations["engine.coordination_patterns"]!({}, {} as never) as { advisory: boolean; patterns: unknown[] };
    expect(result.advisory).toBe(true);
    expect(result.patterns).toHaveLength(2);
    for (const pattern of COORDINATION_PATTERNS) {
      const graph = pattern.steps.map(step => ({ ...task(step.id), dependencies: [...step.depends_on] }));
      expect(() => validateGoalDag(graph)).not.toThrow();
    }
  });
  it("delivers only direct dependency results as bounded untrusted handoffs", async () => {
    const f = fixture();
    f.host.launch = vi.fn(async (t, id) => ({ id, ok: true, output: t.id === "a" ? "x".repeat(5000) : t.id }));
    await executeGoalDag([task("a"), task("other"), task("b", ["a"])], f.host);
    const call = f.host.launch.mock.calls.find(([t]) => t.id === "b")!;
    expect(call[2]).toHaveLength(1);
    expect(call[2][0]).toMatchObject({ taskId: "a", workerId: "worker:a", truncated: true });
    expect(call[2][0].output).toHaveLength(3000);
    expect(f.snapshot().messages).toHaveLength(1);
    expect(f.snapshot().messages?.[0]?.recipients).toEqual(["worker:b"]);
  });
  it("reconstructs dependency handoffs after journal recovery", async () => {
    const f = fixture({ taskBlackboardEnabled: true, tasks: { a: { status: "completed", workerId: "worker:a", result: { id: "worker:a", ok: true, output: "evidence" } }, b: { status: "pending", workerId: "worker:b" } } });
    await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(f.host.launch.mock.calls[0]?.[2]).toEqual([{ taskId: "a", workerId: "worker:a", output: '"evidence"', truncated: false }]);
  });
  it("keeps a run's rollout choice stable while preserving legacy handoffs", async () => {
    const f = fixture(); f.host.taskBlackboardEnabled = false;
    await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(f.snapshot().taskBlackboardEnabled).toBe(false);
    expect(f.snapshot().messages).toBeUndefined();
    expect(f.host.launch.mock.calls.find(([t]) => t.id === "b")?.[2]).toHaveLength(1);
    const restart = fixture(f.snapshot());
    expect((await executeGoalDag([task("a"), task("b", ["a"])], restart.host)).taskBlackboardEnabled).toBe(false);
  });
  it("dispatches prerequisites before dependents and replays completed tasks without workers", async () => {
    const f = fixture(); const tasks = [task("b", ["a"]), task("a")];
    await executeGoalDag(tasks, f.host);
    expect(f.host.launch.mock.calls.map(([t]) => t.id)).toEqual(["a", "b"]);
    const restart = fixture(f.snapshot());
    expect((await executeGoalDag(tasks, restart.host)).tasks.b?.status).toBe("completed");
    expect(restart.host.launch).not.toHaveBeenCalled();
  });
  it("admits one bounded expansion, gives children only parent-derived authority, and resumes the saved graph", async () => {
    const f = fixture();
    f.host.dynamicExpansionEnabled = true;
    f.host.remainingTaskBudgetTokens = vi.fn(async () => 400);
    f.host.admitExpansion = vi.fn(async () => ({ ok: true as const }));
    f.host.launch = vi.fn(async (candidate, id) => candidate.id === "root"
      ? { id, ok: true, output: { [GOAL_EXPANSION_OUTPUT_KEY]: { version: 1, tasks: [
        { id: "verify", title: "Verify", subtask_spec: "Verify the parent's result", budget_tokens: 300 },
      ] } } }
      : { id, ok: true, output: "verified" });
    const tasks = [task("root")];
    const result = await executeGoalDag(tasks, f.host);
    const childId = result.expansionReceipts?.root?.taskIds[0];
    expect(result.expansionReceipts?.root).toMatchObject({ status: "admitted", taskIds: [expect.any(String)] });
    expect(result.tasks[childId!]?.status).toBe("completed");
    expect(result.taskDefinitions?.map(candidate => candidate.id)).toEqual(["root", childId]);
    expect(f.host.admitExpansion).toHaveBeenCalledWith(expect.objectContaining({
      parent: expect.objectContaining({ id: "root" }),
      tasks: [expect.objectContaining({ id: childId, assigned_role: "schema-validator", dependencies: ["root"], planner: false, expansion_depth: 1, budget_tokens: 300 })],
      allTasks: expect.arrayContaining([expect.objectContaining({ id: "root" }), expect.objectContaining({ id: childId })]),
    }));
    expect(f.host.launch.mock.calls.map(([candidate]) => candidate.id)).toEqual(["root", childId]);

    const resumed = fixture(result);
    const resumedResult = await executeGoalDag([task("root")], resumed.host);
    expect(resumedResult.tasks[childId!]?.status).toBe("completed");
    expect(resumed.host.launch).not.toHaveBeenCalled();
  });
  it("keeps the completed goal when host expansion admission rejects and records the decision", async () => {
    const f = fixture();
    f.host.dynamicExpansionEnabled = true;
    f.host.remainingTaskBudgetTokens = vi.fn(async () => 200);
    f.host.admitExpansion = vi.fn(async () => ({ ok: false as const, reason: "scope_revoked" }));
    f.host.launch = vi.fn(async (_candidate, id) => ({ id, ok: true, output: { [GOAL_EXPANSION_OUTPUT_KEY]: { version: 1, tasks: [
      { id: "follow-up", title: "Follow up", subtask_spec: "Perform the bounded follow-up", budget_tokens: 100 },
    ] } } }));
    const result = await executeGoalDag([task("root")], f.host);
    expect(result.tasks.root?.status).toBe("completed");
    expect(result.expansionReceipts?.root).toMatchObject({ status: "rejected", reason: "scope_revoked", taskIds: [] });
    expect(f.host.launch).toHaveBeenCalledOnce();
  });
  it("serializes simultaneous expansions against the 12-task graph ceiling", async () => {
    const f = fixture();
    f.host.concurrency = 2;
    f.host.dynamicExpansionEnabled = true;
    f.host.remainingTaskBudgetTokens = vi.fn(async () => 1_000);
    f.host.admitExpansion = vi.fn(async () => ({ ok: true as const }));
    f.host.launch = vi.fn(async (candidate, id) => candidate.id === "root-a" || candidate.id === "root-b"
      ? { id, ok: true, output: { [GOAL_EXPANSION_OUTPUT_KEY]: { version: 1, tasks: [
        { id: "follow-up", title: "Follow up", subtask_spec: `Follow up ${candidate.id}`, budget_tokens: 300 },
      ] } } }
      : { id, ok: true });
    const roots = [task("root-a"), task("root-b")];
    const dependents = Array.from({ length: 9 }, (_, index) => task(`wait-${index}`, ["root-a", "root-b"]));

    const result = await executeGoalDag([...roots, ...dependents], f.host);
    const receipts = Object.values(result.expansionReceipts ?? {});
    expect(Object.keys(result.tasks)).toHaveLength(12);
    expect(receipts.filter(receipt => receipt.status === "admitted")).toHaveLength(1);
    expect(receipts.filter(receipt => receipt.status === "rejected")).toMatchObject([
      expect.objectContaining({ reason: "goal_expansion_graph_limit_exceeded", taskIds: [] }),
    ]);
    expect(f.host.admitExpansion).toHaveBeenCalledOnce();
  });
  it("keeps independent work bounded and blocks descendants of failed workers", async () => {
    const f = fixture(); let active = 0, maximum = 0;
    f.host.concurrency = 2;
    f.host.launch = vi.fn(async (t, id) => { active++; maximum = Math.max(maximum, active); await Promise.resolve(); active--; return { id, ok: t.id !== "bad" }; });
    const result = await executeGoalDag([task("bad"), task("a"), task("c"), task("blocked", ["bad"])], f.host);
    expect(maximum).toBe(2); expect(result.tasks.blocked?.status).toBe("blocked");
    expect(result.escalations).toEqual([expect.objectContaining({ taskId: "bad", reason: "worker_failed", nextAction: "investigate_failure", blockedTasks: ["blocked"] })]);
    expect(f.host.launch.mock.calls.map(([t]) => t.id)).not.toContain("blocked");
  });
  it("dispatches a newly unblocked task while an unrelated worker still occupies a slot", async () => {
    const f = fixture(); f.host.concurrency = 2;
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => { releaseSlow = resolve; });
    let slowStarted!: () => void;
    const started = new Promise<void>(resolve => { slowStarted = resolve; });
    let slowCompleted = false;
    const launched: string[] = [];
    f.host.launch = vi.fn(async (t, id) => {
      launched.push(t.id);
      if (t.id === "slow") { slowStarted(); await slow; slowCompleted = true; }
      return { id, ok: true };
    });
    const run = executeGoalDag([task("slow"), task("fast"), task("dependent", ["fast"])], f.host);
    await started;
    await vi.waitFor(() => expect(launched).toContain("dependent"));
    expect(launched).toContain("dependent");
    expect(slowCompleted).toBe(false);
    releaseSlow();
    await run;
  });
  it("lets unrelated ready work pass a task waiting for the same shared environment", async () => {
    const f = fixture(); f.host.concurrency = 2;
    let releaseContainer!: () => void;
    const containerGate = new Promise<void>(resolve => { releaseContainer = resolve; });
    let containerStarted!: () => void;
    const started = new Promise<void>(resolve => { containerStarted = resolve; });
    const launched: string[] = [];
    f.host.launch = vi.fn(async (t, id) => {
      launched.push(t.id);
      if (t.id === "container-a") { containerStarted(); await containerGate; }
      return { id, ok: true };
    });
    const containerA = { ...task("container-a"), resource_keys: ["project.container"] };
    const containerB = { ...task("container-b"), resource_keys: ["project.container"] };
    const run = executeGoalDag([containerA, containerB, task("docs")], f.host);
    await started;
    for (let i = 0; i < 20 && !launched.includes("docs"); i++) await Promise.resolve();
    expect(launched).toContain("docs");
    expect(launched).not.toContain("container-b");
    releaseContainer();
    await run;
    expect(launched).toContain("container-b");
  });
  it("cancels only explicitly grouped redundant work and preserves a late stop outcome", async () => {
    const f = fixture();
    f.host.concurrency = 2;
    f.host.redundantCancellationEnabled = true;
    f.host.acquireResources = async (_candidate, _id, onState) => {
      await onState?.({ status: "running", startedAt: Date.now() });
      return async () => {};
    };
    let releaseSlow!: () => void;
    const stop = new Promise<void>(resolve => { releaseSlow = resolve; });
    const launched: string[] = [];
    f.host.launch = vi.fn(async (candidate, id) => {
      launched.push(candidate.id);
      if (candidate.id === "slow") {
        await stop;
        return { id, ok: false, status: "terminated", error: "worker_cancelled" };
      }
      return { id, ok: true, output: "verified alternative" };
    });
    f.host.cancel = vi.fn(async () => { releaseSlow(); return { outcome: "requested" as const }; });
    const candidates = [
      { ...task("winner"), redundancy_group: "same-investigation" },
      { ...task("slow"), redundancy_group: "same-investigation" },
      { ...task("queued"), redundancy_group: "same-investigation" },
    ];

    const result = await executeGoalDag(candidates, f.host);
    expect(launched).toEqual(["winner", "slow"]);
    expect(f.host.cancel).toHaveBeenCalledOnce();
    expect(result.tasks.winner?.status).toBe("completed");
    expect(result.tasks.slow).toMatchObject({ status: "cancelled", runtime: { status: "cancelled" }, cancellation: { status: "acknowledged", winnerTaskId: "winner", effects: "unknown" } });
    expect(result.tasks.queued).toMatchObject({ status: "cancelled", cancellation: { status: "not_dispatched", winnerTaskId: "winner", effects: "none" } });
  });
  it("does not cancel alternative work when the first result fails verification", async () => {
    const f = fixture();
    f.host.concurrency = 1;
    f.host.redundantCancellationEnabled = true;
    f.host.verify = vi.fn(async taskValue => taskValue.id === "bad"
      ? ({ outcome: "failed" as const, reason: "evidence failed" })
      : ({ outcome: "passed" as const, reason: "evidence passed" }));
    f.host.cancel = vi.fn(async () => ({ outcome: "prevented" as const }));
    const result = await executeGoalDag([
      { ...task("bad"), redundancy_group: "same-investigation" },
      { ...task("good"), redundancy_group: "same-investigation" },
    ], f.host);
    expect(result.tasks.bad?.status).toBe("failed");
    expect(result.tasks.good?.status).toBe("completed");
    expect(f.host.cancel).not.toHaveBeenCalled();
  });
  it("keeps redundant-worker cancellation off unless the host rollout gate is enabled", async () => {
    const f = fixture();
    f.host.concurrency = 2;
    f.host.cancel = vi.fn(async () => ({ outcome: "prevented" as const }));
    const result = await executeGoalDag([
      { ...task("left"), redundancy_group: "same-investigation" },
      { ...task("right"), redundancy_group: "same-investigation" },
    ], f.host);
    expect(result.tasks.left?.status).toBe("completed");
    expect(result.tasks.right?.status).toBe("completed");
    expect(f.host.cancel).not.toHaveBeenCalled();
  });
  it("records a dispatch prevention receipt when cancellation wins during outbox delivery", async () => {
    const f = fixture();
    f.host.concurrency = 2;
    f.host.redundantCancellationEnabled = true;
    let releaseDispatch!: () => void;
    let signalDispatchStarted!: () => void;
    const dispatchStarted = new Promise<void>(resolve => { signalDispatchStarted = resolve; });
    const dispatchGate = new Promise<void>(resolve => { releaseDispatch = resolve; });
    f.host.dispatch = vi.fn(async (candidate, id) => {
      if (candidate.id === "slow") {
        signalDispatchStarted();
        await dispatchGate;
        return { acknowledged: false, reason: "goal_dispatch_cancelled_before_start" };
      }
      return { acknowledged: true, result: { id, ok: true } };
    });
    f.host.cancel = vi.fn(async () => {
      releaseDispatch();
      return { outcome: "prevented" as const, effects: "unknown" as const };
    });
    const run = executeGoalDag([
      { ...task("winner"), redundancy_group: "same-investigation" },
      { ...task("slow"), redundancy_group: "same-investigation" },
    ], f.host);
    await dispatchStarted;
    const result = await run;
    expect(result.tasks.slow).toMatchObject({ status: "cancelled", cancellation: { status: "not_dispatched", effects: "unknown" } });
    expect(f.host.cancel).toHaveBeenCalledOnce();
  });
  it("runs workers assigned to different containers concurrently and records scheduling state", async () => {
    const f = fixture(); f.host.concurrency = 2;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let bothStarted!: () => void;
    const both = new Promise<void>(resolve => { bothStarted = resolve; });
    const started: string[] = [];
    f.host.acquireResources = vi.fn(async (t, _holder, report) => {
      const queuedAt = Date.now();
      await report?.({ status: "waiting", capability: t.runtime_capability, queuedAt, queuePosition: 1 });
      await report?.({ status: "assigned", capability: t.runtime_capability, queuedAt, assignedAt: Date.now(), queueWaitMs: 4 });
      return async () => {};
    });
    f.host.launch = vi.fn(async (t, id) => {
      started.push(t.id);
      if (started.length === 2) bothStarted();
      await gate;
      return { id, ok: true };
    });
    const aKey = `runtime.project.${"a".repeat(40)}`;
    const bKey = `runtime.project.${"b".repeat(40)}`;
    const a = { ...task("a"), runtime_capability: "media.ffmpeg", runtime_resource_key: aKey, resource_keys: [aKey] };
    const b = { ...task("b"), runtime_capability: "browser.chrome", runtime_resource_key: bKey, resource_keys: [bKey] };
    const run = executeGoalDag([a, b], f.host);
    await both;
    expect(started).toEqual(["a", "b"]);
    release();
    const result = await run;
    expect(result.tasks.a?.runtime).toMatchObject({ status: "completed", capability: "media.ffmpeg", queueWaitMs: 4 });
    expect(result.tasks.b?.runtime).toMatchObject({ status: "completed", capability: "browser.chrome" });
  });
  it("runs one opt-in fixer for a confirmed failure and retains the original escalation", async () => {
    const f = fixture(); f.host.fixerEnabled = true;
    f.host.launch = vi.fn(async (_task, id) => ({ id, ok: false, error: "test failed" }));
    f.host.fix = vi.fn(async (_task, id) => ({ id, ok: true, output: "repair and checks" }));
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(f.host.fix).toHaveBeenCalledTimes(1);
    expect(result.fixers?.a).toMatchObject({ status: "completed", workerId: "worker:a:fix" });
    expect(result.tasks.a?.status).toBe("failed");
    expect(result.tasks.b?.status).toBe("blocked");
    const restart = fixture(f.snapshot()); restart.host.fix = vi.fn();
    await executeGoalDag([task("a"), task("b", ["a"])], restart.host);
    expect(restart.host.fix).not.toHaveBeenCalled();
  });
  it("caps automatic fixer workers per goal and keeps unfixed task failures escalated", async () => {
    const f = fixture();
    f.host.fixerEnabled = true;
    f.host.maxFixersPerGoal = 1;
    f.host.launch = vi.fn(async (_task, id) => ({ id, ok: false, error: "confirmed test failure" }));
    f.host.fix = vi.fn(async (_task, id) => ({ id, ok: true, output: "repaired" }));
    const result = await executeGoalDag([task("a"), task("b"), task("c")], f.host);

    expect(f.host.fix).toHaveBeenCalledOnce();
    expect(Object.keys(result.fixers ?? {})).toEqual(["a"]);
    expect(Object.values(result.tasks).every(state => state.status === "failed")).toBe(true);
    expect(result.escalations?.map(item => item.taskId)).toEqual(["a", "b", "c"]);
    expect(result.maxFixersPerGoal).toBe(1);
  });
  it("honors the hard fixer ceiling of two for a larger failed graph", async () => {
    const f = fixture();
    f.host.fixerEnabled = true;
    f.host.maxFixersPerGoal = 2;
    f.host.launch = vi.fn(async (_task, id) => ({ id, ok: false, error: "confirmed test failure" }));
    f.host.fix = vi.fn(async (_task, id) => ({ id, ok: true, output: "repair attempted" }));

    const result = await executeGoalDag([task("a"), task("b"), task("c"), task("d")], f.host);

    expect(f.host.fix).toHaveBeenCalledTimes(2);
    expect(Object.keys(result.fixers ?? {})).toEqual(["a", "b"]);
    expect(result.maxFixersPerGoal).toBe(2);
    expect(result.escalations?.map(item => item.taskId)).toEqual(["a", "b", "c", "d"]);
  });
  it("lowers a persisted fixer budget on resume and never exceeds the current host limit", async () => {
    const f = fixture({
      fixerEnabled: true,
      maxFixersPerGoal: 2,
      tasks: {
        a: { status: "failed", workerId: "worker:a", result: { id: "worker:a", ok: false, error: "failed" } },
        b: { status: "failed", workerId: "worker:b", result: { id: "worker:b", ok: false, error: "failed" } },
      },
      fixers: { a: { status: "failed", workerId: "worker:a:fix", result: { id: "worker:a:fix", ok: false, error: "repair failed" } } },
    });
    f.host.fixerEnabled = true;
    f.host.maxFixersPerGoal = 1;
    f.host.fix = vi.fn();

    const result = await executeGoalDag([task("a"), task("b")], f.host);

    expect(f.host.fix).not.toHaveBeenCalled();
    expect(result.maxFixersPerGoal).toBe(1);
    expect(Object.keys(result.fixers ?? {})).toEqual(["a"]);
  });
  it.each([-1, 3, 1.5])("rejects invalid host fixer budget %s", async maxFixersPerGoal => {
    const f = fixture();
    f.host.maxFixersPerGoal = maxFixersPerGoal;
    await expect(executeGoalDag([task("a")], f.host)).rejects.toThrow("invalid_goal_fixer_limit");
  });
  it("does not invoke the fixer when a worker's outcome is uncertain", async () => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "running", workerId: "worker:a" } } });
    f.host.fix = vi.fn();
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(f.host.fix).not.toHaveBeenCalled();
  });
  it.each(["awaiting_human_input", "awaiting_planner_input", "outcome_uncertain"])("never fixes a worker suspended in %s", async status => {
    const f = fixture(); f.host.fixerEnabled = true;
    f.host.launch = vi.fn(async (_task, id) => ({ id, ok: false, status }));
    f.host.fix = vi.fn();
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(result.tasks.b?.status).toBe("blocked");
    expect(f.host.fix).not.toHaveBeenCalled();
  });
  it("recovers a lost fixer acknowledgement without starting a second fixer", async () => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "failed", workerId: "worker:a", result: { id: "worker:a", ok: false, error: "failed" } } }, fixers: { a: { status: "running", workerId: "worker:a:fix" } } });
    f.host.fix = vi.fn(); f.host.recover = vi.fn(async id => ({ id, ok: true, output: "fixed" }));
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.fixers?.a?.status).toBe("completed");
    expect(f.host.fix).not.toHaveBeenCalled();
  });
  it("reconciles a running fixer after the feature flag is disabled without spawning again", async () => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "failed", workerId: "worker:a", result: { id: "worker:a", ok: false, error: "failed" } } }, fixers: { a: { status: "running", workerId: "worker:a:fix" } } });
    f.host.fixerEnabled = false;
    f.host.fix = vi.fn();
    f.host.recover = vi.fn(async () => undefined);
    const result = await executeGoalDag([task("a")], f.host);
    expect(f.host.recover).toHaveBeenCalledWith("worker:a:fix");
    expect(f.host.fix).not.toHaveBeenCalled();
    expect(result.fixers?.a?.status).toBe("needs_review");
  });
  it("does not let a persisted opt-in override a disabled host fixer flag", async () => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "failed", workerId: "worker:a", result: { id: "worker:a", ok: false, error: "failed" } } } });
    f.host.fixerEnabled = false;
    f.host.fix = vi.fn();

    const result = await executeGoalDag([task("a")], f.host);

    expect(f.host.fix).not.toHaveBeenCalled();
    expect(result.fixerEnabled).toBe(false);
    expect(result.tasks.a?.status).toBe("failed");
  });
  it("keeps a recovered fixer waiting on human input in review", async () => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "failed", workerId: "worker:a", result: { id: "worker:a", ok: false, error: "failed" } } }, fixers: { a: { status: "running", workerId: "worker:a:fix" } } });
    f.host.fixerEnabled = false;
    f.host.recover = vi.fn(async id => ({ id, ok: false, status: "awaiting_human_input" }));
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.fixers?.a?.status).toBe("needs_review");
  });
  it("escalates an uncertain recovered failure without launching a fixer", async () => {
    const f = fixture({ fixerEnabled: true, tasks: { a: { status: "running", workerId: "worker:a" } } });
    f.host.recover = vi.fn(async id => ({ id, ok: false, status: "outcome_uncertain" }));
    f.host.fix = vi.fn();
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(f.host.fix).not.toHaveBeenCalled();
  });
  it("marks a fixer waiting for approval as needing review", async () => {
    const f = fixture(); f.host.fixerEnabled = true;
    f.host.launch = vi.fn(async (_task, id) => ({ id, ok: false }));
    f.host.fix = vi.fn(async (_task, id) => ({ id, ok: false, status: "awaiting_human_input" }));
    const result = await executeGoalDag([task("a")], f.host);
    expect(result.fixers?.a?.status).toBe("needs_review");
  });
  it("recovers a completed worker after a lost acknowledgement", async () => {
    const f = fixture({ tasks: { a: { status: "running", workerId: "worker:a" } } });
    f.host.recover = vi.fn(async id => ({ id, ok: true, output: "committed" }));
    expect((await executeGoalDag([task("a")], f.host)).tasks.a?.result?.output).toBe("committed");
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("reconciles an approval-held review on explicit re-entry only with a matching confirmed receipt", async () => {
    const f = fixture({ tasks: { a: { status: "needs_review", workerId: "worker:a", result: { id: "worker:a", ok: false, status: "awaiting_human_input" } } } });
    f.host.recover = vi.fn(async id => ({ id, ok: true, output: "approved-output" }));
    const result = await executeGoalDag([task("a")], f.host);
    expect(f.host.recover).toHaveBeenCalledWith("worker:a");
    expect(f.host.launch).not.toHaveBeenCalled();
    expect(result.tasks.a?.status).toBe("completed");
    expect(f.snapshot().tasks.a).toMatchObject({ status: "completed", result: { id: "worker:a", ok: true, output: "approved-output" } });
  });
  it("keeps approval-held review open without a matching receipt", async () => {
    const f = fixture({ tasks: { a: { status: "needs_review", workerId: "worker:a", result: { id: "worker:a", ok: false, status: "awaiting_human_input" } }, b: { status: "pending", workerId: "worker:b" } } });
    f.host.recover = vi.fn(async () => undefined);
    await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(f.snapshot().tasks.a?.status).toBe("needs_review");
    expect(f.snapshot().tasks.b?.status).toBe("blocked");
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("rejects a receipt for a different worker id", async () => {
    const f = fixture({ tasks: { a: { status: "needs_review", workerId: "worker:a", result: { id: "worker:a", ok: false, status: "awaiting_human_input" } } } });
    f.host.recover = vi.fn(async () => ({ id: "worker:other", ok: true, output: "x" }));
    await executeGoalDag([task("a")], f.host);
    expect(f.snapshot().tasks.a?.status).toBe("needs_review");
    expect(f.snapshot().tasks.a?.result).toMatchObject({ id: "worker:a", ok: false });
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("persists a stable dispatch identity before delivery and uses the existing worker session", async () => {
    const f = fixture();
    const dispatchIds: string[] = [];
    f.host.dispatch = vi.fn(async (_task, id, _handoffs, dispatchId) => { dispatchIds.push(dispatchId); return { acknowledged: true, result: { id, ok: true } }; });
    await executeGoalDag([task("a")], f.host);
    expect(dispatchIds).toEqual(["dispatch:worker:a:1"]);
    expect(f.snapshot().tasks.a?.dispatchId).toBe(dispatchIds[0]);
    const resumed = fixture(f.snapshot()); resumed.host.dispatch = vi.fn();
    await executeGoalDag([task("a")], resumed.host);
    expect(resumed.host.dispatch).not.toHaveBeenCalled();
  });
  it("commits the running journal and dispatch outbox together before delivery", async () => {
    const f = fixture();
    const order: string[] = [];
    f.host.commitDispatches = vi.fn(async (journal, dispatches) => {
      expect(journal.tasks.a).toMatchObject({ status: "running", dispatchId: "dispatch:worker:a:1" });
      expect(dispatches).toEqual([{ task: expect.objectContaining({ id: "a" }), workerId: "worker:a", dispatchId: "dispatch:worker:a:1" }]);
      order.push("atomic-commit");
    });
    f.host.dispatch = vi.fn(async (_task, id) => { order.push("deliver"); return { acknowledged: true, result: { id, ok: true } }; });
    await executeGoalDag([task("a")], f.host);
    expect(order).toEqual(["atomic-commit", "deliver"]);
  });
  it("does not deliver when the atomic journal and outbox commit fails", async () => {
    const f = fixture();
    f.host.commitDispatches = vi.fn(async () => { throw new Error("storage offline"); });
    f.host.dispatch = vi.fn();
    await expect(executeGoalDag([task("a")], f.host)).rejects.toThrow("storage offline");
    expect(f.host.dispatch).not.toHaveBeenCalled();
  });
  it("recovers a lost dispatch acknowledgement without creating another attempt", async () => {
    const f = fixture();
    f.host.dispatch = vi.fn(async () => ({ acknowledged: false }));
    f.host.recover = vi.fn(async () => undefined);
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a?.status).toBe("needs_review");
    expect(result.tasks.b?.status).toBe("blocked");
    expect(f.host.dispatch).toHaveBeenCalledOnce();
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("holds an interrupted delivering wave on restored journal without replay", async () => {
    const tasks = [task("a"), task("b", ["a"])];
    const f = fixture();
    let enteredDelivery!: () => void;
    let releaseDelivery!: () => void;
    const delivering = new Promise<void>(resolve => { enteredDelivery = resolve; });
    const lostReceipt = new Promise<void>(resolve => { releaseDelivery = resolve; });
    let outboxStatus = "intent";
    f.host.commitDispatches = vi.fn(async (journal, dispatches) => {
      expect(dispatches).toHaveLength(1);
      await f.host.save!(journal);
      outboxStatus = "intent";
    });
    f.host.recover = vi.fn(async () => { outboxStatus = "review"; return undefined; });
    f.host.dispatch = vi.fn(async () => {
      // Persist the boundary observed by a replacement parent, then lose the receipt.
      outboxStatus = "delivering";
      enteredDelivery();
      await lostReceipt;
      return { acknowledged: false };
    });
    const originalRun = executeGoalDag(tasks, f.host);
    await delivering;
    expect(f.snapshot().tasks.a).toMatchObject({ status: "running", dispatchId: "dispatch:worker:a:1" });
    expect(outboxStatus).toBe("delivering");

    // A process restart restores only the durable journal; no execution receipt exists.
    const restarted = fixture(f.snapshot());
    restarted.host.recover = vi.fn(async () => { outboxStatus = "review"; return undefined; });
    restarted.host.dispatch = vi.fn();
    const recovered = await executeGoalDag(tasks, restarted.host);
    expect(recovered.tasks.a?.status).toBe("needs_review");
    expect(recovered.tasks.b?.status).toBe("blocked");
    expect(restarted.host.dispatch).not.toHaveBeenCalled();
    expect(restarted.host.launch).not.toHaveBeenCalled();

    releaseDelivery();
    const originalResult = await originalRun;
    expect(originalResult.tasks.a?.status).toBe("needs_review");
    expect(f.host.dispatch).toHaveBeenCalledOnce();
    expect(f.host.launch).not.toHaveBeenCalled();
    expect(outboxStatus).toBe("review");
  });
  it("requires review for uncertain effects instead of blindly replaying mutations", async () => {
    const f = fixture({ tasks: { a: { status: "running", workerId: "worker:a" }, b: { status: "pending", workerId: "worker:b" } } });
    const result = await executeGoalDag([task("a"), task("b", ["a"])], f.host);
    expect(result.tasks.a?.status).toBe("needs_review"); expect(result.tasks.b?.status).toBe("blocked");
    expect(result.escalations).toEqual([expect.objectContaining({ taskId: "a", reason: "outcome_uncertain", nextAction: "verify_effects_before_retry", blockedTasks: ["b"] })]);
    expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("checkpoints a wave before any worker effect and preserves it across storage failure", async () => {
    const f = fixture(); f.host.save = vi.fn(async () => { throw new Error("storage offline"); });
    await expect(executeGoalDag([task("a")], f.host)).rejects.toThrow("storage offline"); expect(f.host.launch).not.toHaveBeenCalled();
  });
  it("observes the whole wave before propagating a status-publication failure", async () => {
    const f = fixture(); let release!: () => void, settled = false;
    f.host.publish = vi.fn(async (task, state) => { if (task.id === "a" && state.status === "running") throw new Error("status unavailable"); });
    f.host.launch = vi.fn(async (_task, id) => { await new Promise<void>(resolve => { release = resolve; }); return { id, ok: true }; });
    const run = executeGoalDag([task("a"), task("b")], f.host);
    const observed = run.then(() => { settled = true; }, () => { settled = true; });
    await vi.waitFor(() => expect(f.host.launch).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false); release();
    await expect(run).rejects.toThrow("status unavailable"); await observed;
    expect(f.snapshot().tasks.b?.status).toBe("completed");
  });
  it("rejects cycles, unknown dependencies and invalid budgets while permitting arbitrary roles", () => {
    expect(() => validateGoalDag([task("a")])).not.toThrow();
    expect(() => validateGoalDag([task("a", ["b"]), task("b", ["a"])])).toThrow("cycle");
    expect(() => validateGoalDag([task("a", ["missing"])])).toThrow("dependency");
    expect(() => validateGoalDag([{ ...task("a"), redundancy_group: "alone" }])).toThrow("at least two tasks");
    expect(() => validateGoalDag([
      { ...task("a"), redundancy_group: "same" },
      { ...task("b", ["a"]), redundancy_group: "same" },
    ])).toThrow("dependent tasks");
    for (const budget_tokens of [NaN, Infinity, 1.5, MAX_SUB_AGENT_BUDGET_TOKENS + 1, 0]) expect(() => validateGoalDag([{ ...task("a"), budget_tokens }])).toThrow("budget");
  });
});
