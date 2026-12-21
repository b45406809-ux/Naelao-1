import { getPlanLimits } from "@naelao/entitlements";
import { describe, expect, it, vi } from "vitest";
import { decisionTools } from "./reasoner.js";
import { estimateTextTokens } from "@naelao/agent-sdk";
import type { UniversalAgentManifest } from "@naelao/agent-sdk";
import { composeUniversalPrompt } from "./prompt-assembly.js";
import { isToolAllowedForRole, sanitizeToolsForRole } from "./agent-firewall.js";
import { goalPlanner, validateGoalDag } from "./prebuilt/goal-planner.js";
import { framePlannerFirstGoal, PLANNER_FIRST_PROTOCOL } from "./planner-first.js";
import { approvalSubjectForAction } from "./loop.js";
import { isNamedProjectSpecialist, isPlannerOperationAllowed, UNIVERSAL_AGENT_BASELINE_PREBUILTS } from "./agent-topology.js";
import { ScriptToolSurface } from "./tool-surface.js";
import type { ScriptEngineEnv } from "./types.js";

const manifest: UniversalAgentManifest = {
  scope: "SPACE_WIDE", role: "CUSTOMER_SUPPORT",
    prompts: { systemPrompt: "Coordinate the project.", instructions: "Work through the shared planner and worker runtime.", userCustomInstructions: "Ask before external changes." },
  capabilities: { enabledPrebuilts: ["knowledge-base"], maxTier: 2 },
  autonomy: { approvalMode: "gate_listed", autoApprovedActions: [], requiresApprovalFor: [] },
};

describe("Batch 04 universal kernel", () => {
  it("compiles the four generic prompt layers in deterministic order", () => {
    const prompt = composeUniversalPrompt({ manifest, planner: true, spaceContext: { name: "Research Space", setup_status: "complete" } });
    const tags = ["universal_operating_kernel", "space_identity", "agent_archetype", "founder_custom_directives"];
    expect(tags.map((tag) => prompt.indexOf(`<${tag}>`))).toEqual([...tags.map((tag) => prompt.indexOf(`<${tag}>`))].sort((a, b) => a - b));
    expect(prompt).toContain("Ask before external changes.");
    expect(prompt).not.toContain("living_business_identity");
  });

  it("uses arbitrary descriptive roles while access remains capability-controlled", () => {
    const tools = sanitizeToolsForRole("CUSTOMER_SUPPORT", [{ name: "Bash" }, { name: "Read" }, { name: "knowledge.search" }, { name: "ticket.create" }]);
    expect(tools.map((tool) => tool.name)).toEqual(["Bash", "Read", "knowledge.search", "ticket.create"]);
    expect(isToolAllowedForRole("CUSTOMER_SUPPORT", "Bash", 1)).toBe(true);
    expect(isToolAllowedForRole("CUSTOMER_SUPPORT", "ticket.create", 3)).toBe(true);
    expect(isToolAllowedForRole("legal-reviewer", "code.execute_bash", 6)).toBe(true);
    expect(isToolAllowedForRole("legal-reviewer", "code.execute_bash", 7)).toBe(false);
  });

  it("frames every parent turn as planner-first while workers execute their assigned leaf task", () => {
    expect(framePlannerFirstGoal("research competitor pricing", { worker: false })).toContain("<planner_first_contract>");
    expect(framePlannerFirstGoal("/goal research competitor pricing", { worker: false })).toContain("research competitor pricing");
    const workerGoal = framePlannerFirstGoal("inspect src/auth.ts", { worker: true });
    expect(workerGoal).toContain("<worker_execution_contract>");
    expect(workerGoal).not.toContain("engine.plan_and_delegate_goal");
  });

  it("documents planner-owned project coordination commands", () => {
    expect(PLANNER_FIRST_PROTOCOL).toContain("choose the smallest useful topology");
    expect(PLANNER_FIRST_PROTOCOL).toContain("one bounded worker");
    expect(PLANNER_FIRST_PROTOCOL).toContain("dependency chain for sequential stages");
    expect(PLANNER_FIRST_PROTOCOL).toContain("independent DAG tasks");
    expect(PLANNER_FIRST_PROTOCOL).toContain("your topology choice never raises them");
    expect(PLANNER_FIRST_PROTOCOL).toContain("required specialist");
    expect(PLANNER_FIRST_PROTOCOL).toContain("read the existing project_journal decision");
    expect(PLANNER_FIRST_PROTOCOL).toContain("admin or owner reviews");
    expect(PLANNER_FIRST_PROTOCOL).toContain("recorded workspace head");
    expect(PLANNER_FIRST_PROTOCOL).toContain("'project agents list'");
    expect(PLANNER_FIRST_PROTOCOL).toContain("AskUser tool");
    expect(PLANNER_FIRST_PROTOCOL).toContain("Never put a clarification question in an answer message");
    expect(UNIVERSAL_AGENT_BASELINE_PREBUILTS).toContain("project-coordination");
    expect(UNIVERSAL_AGENT_BASELINE_PREBUILTS).toContain("space-coordination");
    expect(UNIVERSAL_AGENT_BASELINE_PREBUILTS).toContain("executive-cabinet");
    expect(UNIVERSAL_AGENT_BASELINE_PREBUILTS).not.toContain("code-exec");
    expect(UNIVERSAL_AGENT_BASELINE_PREBUILTS).not.toContain("runtime-discovery");
  });

  it("derives named specialists only from the trusted allowed-project roster", () => {
    expect(isNamedProjectSpecialist({ projectId: "p", agentId: "lead", defaultAgentId: "lead", allowedAgentIds: ["lead", "researcher"] })).toBe(false);
    expect(isNamedProjectSpecialist({ projectId: "p", agentId: "researcher", defaultAgentId: "lead", allowedAgentIds: ["lead", "researcher"] })).toBe(true);
    expect(isNamedProjectSpecialist({ projectId: "p", agentId: "stranger", defaultAgentId: "lead", allowedAgentIds: ["lead", "researcher"] })).toBe(false);
    expect(isNamedProjectSpecialist({ projectId: "p", agentId: "naelao-agent", allowedAgentIds: ["naelao-agent", "researcher"] })).toBe(false);
    expect(isNamedProjectSpecialist({ agentId: "researcher", defaultAgentId: "lead", allowedAgentIds: ["researcher"] })).toBe(false);
  });

  it("gives Space, Project and named specialist turns distinct operating guidance", async () => {
    const env: ScriptEngineEnv = { scriptsBucket: { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket };
    const space = await new ScriptToolSurface(env, [], { plannerScope: "space", assistantRole: "space_assistant" }).activeCatalog();
    const project = await new ScriptToolSurface(env, [], { plannerScope: "project", assistantRole: "project_assistant" }).activeCatalog();
    const specialist = await new ScriptToolSurface(env, [], { assistantRole: "project_specialist" }).activeCatalog();
    expect(space).toContain("Scope: Space assistant");
    expect(space).not.toContain("Scope: Project assistant");
    expect(project).toContain("Scope: Project assistant");
    expect(project).not.toContain("Scope: Space assistant");
    expect(specialist).toContain("Scope: named Project specialist");
  });

  it("loads the reduced catalog once per run and stays within the proposed token budget", async () => {
    const list = vi.fn(async () => ({ objects: [], truncated: false }));
    const tools = new ScriptToolSurface({ scriptsBucket: { list } as unknown as R2Bucket }, [], { plannerScope: "space", assistantRole: "space_assistant" });
    const [first, second] = await Promise.all([tools.activeCatalog(), tools.activeCatalog()]);
    expect(first).toBe(second);
    expect(list).toHaveBeenCalledTimes(1);
    expect(estimateTextTokens(first)).toBeLessThanOrEqual(600);
  });

  it("keeps worker-owned domain actions behind the parent planner boundary", () => {
    expect(isPlannerOperationAllowed("space", "delegate_to_space_worker")).toBe(true);
    expect(isPlannerOperationAllowed("space", "agent.send")).toBe(true);
    expect(isPlannerOperationAllowed("project", "agent.send")).toBe(true);
    expect(isPlannerOperationAllowed("space", "engine.coordination_patterns")).toBe(true);
    expect(isPlannerOperationAllowed("project", "engine.coordination_patterns")).toBe(true);
    expect(isPlannerOperationAllowed("space", "project.create")).toBe(false);
    expect(isPlannerOperationAllowed("project", "thread.delegate")).toBe(true);
    expect(isPlannerOperationAllowed("project", "project_journal.read_decision")).toBe(true);
    expect(isPlannerOperationAllowed("space", "project_journal.read_decision")).toBe(false);
    expect(isPlannerOperationAllowed("project", "project_journal.read_workspace_excerpt")).toBe(true);
    expect(isPlannerOperationAllowed("space", "project_journal.read_workspace_excerpt")).toBe(false);
    expect(isPlannerOperationAllowed("project", "project_journal.read_decisions")).toBe(false);
    expect(isPlannerOperationAllowed("project", "project_journal.list_sessions")).toBe(true);
    expect(isPlannerOperationAllowed("space", "project_journal.list_sessions")).toBe(false);
    expect(isPlannerOperationAllowed("project", "project_journal.ask_session")).toBe(true);
    expect(isPlannerOperationAllowed("space", "project_journal.ask_session")).toBe(false);
    expect(isPlannerOperationAllowed("project", "Read")).toBe(true); // NPR8: planner Read is the read-only planner tool
    expect(isPlannerOperationAllowed("space", "Edit")).toBe(false);
    expect(isPlannerOperationAllowed("project", "Edit")).toBe(false);
  });

  it.each(["space", "project"] as const)("strips file mutation tools from a %s planner before disclosure and invocation", async (plannerScope) => {
    const put = vi.fn(), get = vi.fn(async () => null);
    const env: ScriptEngineEnv = {
      scriptsBucket: { put, get, head: vi.fn(async () => null), list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket,
      spaceId: "s", projectId: "p", agentId: "a", tenantId: "t", codeGrantIsActive: async () => true,
    };
    const tools = new ScriptToolSurface(env, ["r2-workspace", "code-exec", "project-journal", "sub-agent"], { plannerScope });
    // NPR8: planners get typed read tools and no shell.
    expect(tools.availableOperations()).toEqual(expect.arrayContaining(["Read", "Glob", "Grep", "Delegate", "Discover", "Naelao"]));
    expect(tools.availableOperations()).not.toContain("Bash");
    expect(tools.availableOperations()).not.toContain("Edit");
    if (plannerScope === "project") {
      expect(tools.availableOperations()).toContain("project_journal.read_decision");
      expect(tools.availableOperations()).toContain("project_journal.read_workspace_excerpt");
    } else {
      expect(tools.availableOperations()).not.toContain("project_journal.read_decision");
      expect(tools.availableOperations()).not.toContain("project_journal.read_workspace_excerpt");
    }
    expect(tools.availableOperations()).not.toContain("Edit");
    expect(tools.availableOperations()).not.toContain("Write");
    expect(tools.availableOperations()).not.toContain("agent.send");
    expect(decisionTools(undefined, tools.availableOperations()).map((tool) => tool.name)).not.toContain("Edit");
    expect(decisionTools(undefined, ["Bash", "Read", "Edit"]).map((tool) => tool.name)).toContain("Edit");
    for (const name of ["Edit", "edit", "patch_file", "Write"]) {
      await expect(tools.run(name, { path: "src/a.ts", old: "a", new: "b" }))
        .resolves.toMatchObject({ ok: false, error: expect.stringContaining("planner_capability_boundary") });
    }
    // NPR8: Read is a planner tool now (read-only); a missing file is a normal read error, not a boundary.
    for (const readName of ["Read"]) {
      await expect(tools.run(readName, { path: "src/a.ts" }))
        .resolves.toMatchObject({ ok: false, error: expect.not.stringContaining("planner_capability_boundary") });
    }
    await expect(tools.run("code.execute_bash", { commands: "cat src/a.ts" }))
      .resolves.toMatchObject({ ok: false, error: expect.stringContaining("planner_capability_boundary") });
    if (plannerScope === "project") {
      await expect(tools.run("Bash", { command: "naelao project decision decision-42 --revision 3" }))
        .resolves.toMatchObject({ ok: true, output: { ok: false, reason: "project_journal_decision_not_found" } });
      await expect(tools.run("project_journal.read_workspace_excerpt", {
        path: "src/a.ts", revision: 3, start_line: 1, line_count: 1, max_bytes: 128,
      })).resolves.toMatchObject({ ok: true, output: { ok: false, reason: "project_journal_workspace_excerpt_unavailable" } });
      await expect(tools.run("Bash", { command: "naelao project decision decision-42 --revision 3 | cat src/a.ts" }))
        .resolves.toMatchObject({ ok: false, error: expect.not.stringContaining("shell_permission_denied") }); // NPR1: cat is a planner read
    } else {
      await expect(tools.run("project_journal.read_workspace_excerpt", {
        path: "src/a.ts", revision: 3, start_line: 1, line_count: 1, max_bytes: 128,
      })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("planner_capability_boundary") });
    }
    await expect(tools.run("Bash", { command: "cat src/a.ts" }))
      .resolves.toMatchObject({ ok: false });
    await expect(tools.run("Bash", { command: "printf safe < src/a.ts" }))
      .resolves.toMatchObject({ ok: false, error: expect.not.stringContaining("shell_permission_denied") }); // NPR1: planners may read
    await expect(tools.run("Bash", { command: "saved-inspector" }))
      .resolves.toMatchObject({ ok: false, error: expect.stringContaining("shell_permission_denied:saved-inspector") });
    await expect(tools.run("Bash", { command: 'naelao agent send --id worker:7 --task "check follow-up"' }))
      .resolves.toMatchObject({ ok: true, output: { ok: false, reason: "sub-agent messaging not available" } });
    const scope = { tenantId: "t", spaceId: "s", projectId: "p", agentId: "a" };
    // The isolated-code broker must enforce the same boundary.
    await expect(env.codeAuthorize!(scope, "storage.read")).resolves.toBe(false);
    await expect(env.codeAuthorize!(scope, "tool:project_journal.read_decision")).resolves.toBe(plannerScope === "project");
    await expect(env.codeAuthorize!(scope, "tool:project_journal.read_workspace_excerpt")).resolves.toBe(plannerScope === "project");
    await expect(env.codeAuthorize!(scope, "storage.write")).resolves.toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("refuses a direct domain operation from a Space planner before it can reach its worker", async () => {
    const tools = new ScriptToolSurface(
      { scriptsBucket: { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket, spaceId: "s", agentId: "a", tenantId: "t" },
      ["workspace-admin", "executive-cabinet"],
      { plannerScope: "space" },
    );
    await expect(tools.run("project.create", { name: "Do not bypass the cabinet" }))
      .resolves.toMatchObject({ ok: false, error: expect.stringContaining("planner_capability_boundary") });
    expect(tools.availableOperations()).not.toContain("delegate_to_space_worker");
    expect(tools.availableOperations()).not.toContain("thread.delegate");
    await expect(tools.activeCatalog()).resolves.toContain("available_operations");
  });

  it("records the actual execution tier without making telemetry part of correctness", async () => {
    const recordExecution = vi.fn();
    const tools = new ScriptToolSurface({
      scriptsBucket: { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket,
      spaceId: "s", agentId: "a", tenantId: "t", recordExecution,
    }, []);
    await expect(tools.run("tools.describe", { name: "tools.describe" })).resolves.toMatchObject({ ok: true, actual_tier: 1 });
    expect(recordExecution).toHaveBeenCalledWith(expect.objectContaining({
      operation: "tools.describe", tier: 1, engine: "sqlite_fs", ok: true,
    }));

    recordExecution.mockImplementation(() => { throw new Error("analytics unavailable"); });
    await expect(tools.run("tools.describe", { name: "tools.describe" })).resolves.toMatchObject({ ok: true });
  });

  it("dispatches through the durable DAG host with bounded worker output budgets", async () => {
    const persistGoalTasks = vi.fn(async () => undefined);
    const spawnSubAgent = vi.fn(async () => ({ id: "batch-1" }));
    const executeGoalDag = vi.fn(async () => ({ tasks: { a: { status: "completed", workerId: "a" } } }));
    const tasks = [{ id: "a", title: "Inspect", subtask_spec: "Inspect auth", assigned_role: "DEV_OPERATOR", file_paths: ["src/auth.ts"], dependencies: [], budget_tokens: 1800 }];
    validateGoalDag(tasks as never);
    const result = await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "secure auth", tasks }, { env: { orchestration: { persistGoalTasks, spawnSubAgent, executeGoalDag } } as never, run: vi.fn() });
    expect(executeGoalDag).toHaveBeenCalledWith("secure auth", [{ ...tasks[0], context_affinity: "shared" }]);
    expect(spawnSubAgent).not.toHaveBeenCalled();
    expect(result).toMatchObject({ max_output_tokens_per_worker: getPlanLimits("free").max_worker_tokens, context_isolation: "no_parent_conversation" });
    executeGoalDag.mockResolvedValueOnce({ tasks: { a: { status: "failed", workerId: "a" } } });
    await expect(goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "secure auth", tasks }, { env: { orchestration: { persistGoalTasks, spawnSubAgent, executeGoalDag } } as never, run: vi.fn() }))
      .resolves.toMatchObject({
        status: "incomplete", completed: false, terminal: true, error_code: "goal_dag_incomplete",
        message: expect.stringContaining("Do not call plan_and_delegate_goal again"),
      });
  });

  it("bounds goal replanning to two distinct plans per assistant turn and rejects exact repeats", async () => {
    const executeGoalDag = vi.fn(async (_objective: string, tasks: Array<{ id: string }>) => ({
      tasks: Object.fromEntries(tasks.map((task) => [task.id, { status: "completed", workerId: task.id }])),
    }));
    const tools = new ScriptToolSurface({
      scriptsBucket: { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket,
      spaceId: "s", agentId: "a", tenantId: "t", workerTokenBudget: 256,
      orchestration: {
        persistGoalTasks: vi.fn(async () => undefined),
        spawnSubAgent: vi.fn(async () => ({ id: "unused" })),
        executeGoalDag,
      },
    } as ScriptEngineEnv, ["goal-planner"], { plannerScope: "project" });
    const plan = (objective: string, id: string) => ({ objective, tasks: [{ id, title: id, subtask_spec: `Do ${id}`, assigned_role: "DEV_OPERATOR", file_paths: [] }] });

    const first = plan("first objective", "first");
    await expect(tools.run("engine.plan_and_delegate_goal", first)).resolves.toMatchObject({ ok: true });
    await expect(tools.run("engine.plan_and_delegate_goal", first)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("goal_plan_repeat_blocked") });
    await expect(tools.run("engine.plan_and_delegate_goal", plan("second objective", "second"))).resolves.toMatchObject({ ok: true });
    await expect(tools.run("engine.plan_and_delegate_goal", plan("third objective", "third"))).resolves.toMatchObject({ ok: false, error: expect.stringContaining("goal_plan_limit_reached") });
    expect(executeGoalDag).toHaveBeenCalledTimes(2);
  });

  it("executes planner DAG requests through the public Bash CLI boundary", async () => {
    const executeGoalDag = vi.fn(async () => ({ tasks: {
      write: { status: "completed" as const, workerId: "worker:write" },
      review: { status: "completed" as const, workerId: "worker:review" },
    } }));
    const plan = { objective: "write a report", tasks: [
      { id: "write", title: "Write report", subtask_spec: "Create report.txt", assigned_role: "DEV_OPERATOR", acceptance_criteria: ["artifact exists"], evidence_checks: [{ criterion: "artifact exists", operation: "workspace.exists:report.txt" }], file_paths: ["report.txt"], communication_recipients: ["review"], budget_tokens: 128 },
      { id: "review", title: "Review report", subtask_spec: "Review report.txt", assigned_role: "REVIEWER", file_paths: ["report.txt"], budget_tokens: 128 },
    ] };
    const env: ScriptEngineEnv = {
      scriptsBucket: { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket,
      spaceId: "s", agentId: "a", tenantId: "t", workerTokenBudget: 256,
      orchestration: { persistGoalTasks: vi.fn(async () => undefined), spawnSubAgent: vi.fn(async () => ({ id: "unused" })), executeGoalDag },
    };
    const tools = new ScriptToolSurface(env, ["goal-planner"], { plannerScope: "project" });
    const command = `naelao goal plan --json '${JSON.stringify(plan)}'`;
    await expect(tools.run("Bash", { command, doing: "Plan and delegate the report" })).resolves.toMatchObject({ ok: true });
    expect(executeGoalDag).toHaveBeenCalledWith("write a report", [
      expect.objectContaining({ id: "write", file_paths: ["report.txt"], budget_tokens: 128 }),
      expect.objectContaining({ id: "review", file_paths: ["report.txt"], budget_tokens: 128 }),
    ]);
    expect(executeGoalDag.mock.calls[0]?.[1][0]).not.toHaveProperty("communication_recipients");
    expect(tools.availableOperations()).not.toContain("engine.plan_and_delegate_goal");
  });

  it("gates the recognized planner CLI by its scoped host operation while preserving raw Bash gating", () => {
    const plan = { objective: "write a report", tasks: [{ id: "write", title: "Write", subtask_spec: "Create report.txt", assigned_role: "DEV_OPERATOR", file_paths: [] }] };
    const command = `naelao goal plan --json '${JSON.stringify(plan)}'`;
    expect(approvalSubjectForAction("Bash", { command })).toEqual({
      name: "engine.plan_and_delegate_goal",
      params: plan,
    });
    expect(approvalSubjectForAction("Bash", { command: "rm -rf /tmp/work" })).toEqual({
      name: "Bash",
      params: { command: "rm -rf /tmp/work" },
    });
  });

  it("binds shell scripts that reach platform or registered commands to a non-trusted subject", () => {
    const ops = new Set(["business-email.send", "task.list", "Bash"]);
    expect(approvalSubjectForAction("Bash", { commands: "python3 -c 'print(6*7)'; ls | wc -l" }, ops).name).toBe("Bash");
    expect(approvalSubjectForAction("Bash", { commands: "echo hi && mail send --to a@b.c" }, ops).name).toBe("Bash.platform_commands");
    expect(approvalSubjectForAction("Bash", { commands: "cat x | business-email.send --params '{}'" }, ops).name).toBe("Bash.platform_commands");
    expect(approvalSubjectForAction("Bash", { commands: "fetch-md https://example.com | head" }, ops).name).toBe("Bash");
    expect(approvalSubjectForAction("Bash", { commands: "task.list --params '{}'" }, ops).name).toBe("Bash");
  });

  it("derives task context affinity and discards planner-supplied worker model ids", async () => {
    const executeGoalDag = vi.fn(async () => ({ tasks: { bulk: { status: "completed", workerId: "bulk" } } }));
    const task = { id: "bulk", title: "Parse records", subtask_spec: "Parse independent receipts", assigned_role: "DEV_OPERATOR", model: "openai/gpt-6-luna", file_paths: [], budget_tokens: 500 };
    await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "parse receipts", tasks: [task] }, {
      env: { orchestration: { persistGoalTasks: vi.fn(), spawnSubAgent: vi.fn(), executeGoalDag } } as never,
      run: vi.fn(),
    });
    expect(executeGoalDag).toHaveBeenCalledWith("parse receipts", [{
      id: "bulk", title: "Parse records", subtask_spec: "Parse independent receipts", assigned_role: "DEV_OPERATOR",
      context_affinity: "isolated", file_paths: [], dependencies: [], budget_tokens: 500,
    }]);
  });

  it("leaves runtime selection to the worker board and discards planner runtime hints", async () => {
    const executeGoalDag = vi.fn(async () => ({ tasks: { media: { status: "completed", workerId: "media" } } }));
    const task = { id: "media", title: "Transcode clip", subtask_spec: "Convert the supplied clip", assigned_role: "DEV_OPERATOR",
      file_paths: ["media/input.mp4"], container_capabilities: ["video.transcode"], budget_tokens: 500, image: "attacker-selected" };
    const result = await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "convert clip", tasks: [task] }, {
      env: { orchestration: { persistGoalTasks: vi.fn(), spawnSubAgent: vi.fn(), executeGoalDag } } as never,
      run: vi.fn(),
    });
    expect(executeGoalDag).toHaveBeenCalledWith("convert clip", [{
      id: "media", title: "Transcode clip", subtask_spec: "Convert the supplied clip", assigned_role: "DEV_OPERATOR",
      context_affinity: "shared", file_paths: ["media/input.mp4"], dependencies: [], budget_tokens: 500,
    }]);
    expect(result).not.toHaveProperty("tasks.0.image");
    expect(() => validateGoalDag([{ ...task, container_capabilities: ["../escape"] } as never])).not.toThrow();
  });

  it("predicts installed runtime requirements for whole task graphs and locks shared runtimes", async () => {
    const executeGoalDag = vi.fn(async () => ({ tasks: { media: { status: "completed", workerId: "media" }, verify: { status: "completed", workerId: "verify" } } }));
    const classifyPlanRuntimes = vi.fn(async ({ steps }: { steps: Array<{ id: string }> }) =>
      steps.filter(step => step.id === "media").map(step => ({ stepId: step.id, capability: "ffmpeg", confidence: 0.93, resourceKey: "runtime.space.abc" })));
    const tasks = [
      { id: "media", title: "Transcode", subtask_spec: "Convert video", assigned_role: "DEV_OPERATOR", file_paths: ["a.mp4"], budget_tokens: 500 },
      { id: "verify", title: "Inspect", subtask_spec: "Review output", assigned_role: "DEV_OPERATOR", file_paths: [], budget_tokens: 500 },
    ];
    await goalPlanner.operations["engine.plan_and_delegate_goal"]!({ objective: "media", tasks }, {
      env: { classifyPlanRuntimes, orchestration: { persistGoalTasks: vi.fn(), spawnSubAgent: vi.fn(), executeGoalDag } } as never,
      commands: new Map([ ["environment.execute", {}] ]) as never,
      run: vi.fn(),
    });
    expect(classifyPlanRuntimes).toHaveBeenCalledOnce();
    expect(executeGoalDag.mock.calls[0]?.[1][0]).toMatchObject({
      runtime_capability: "ffmpeg", runtime_confidence: 0.93, runtime_resource_key: "runtime.space.abc", resource_keys: ["runtime.space.abc"],
    });
    expect(executeGoalDag.mock.calls[0]?.[1][0]?.subtask_spec).toContain("Host runtime recommendation");
    expect(executeGoalDag.mock.calls[0]?.[1][1]).not.toHaveProperty("resource_keys");
  });
});
