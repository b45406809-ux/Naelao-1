import type { UniversalAgentRole } from "@naelao/agent-sdk";
import { isLongPlan } from "../background-goal.js";
import { getPlanLimits } from "@naelao/entitlements";
import type { PrebuiltScript } from "./index.js";
import { DEFAULT_SUB_AGENT_BUDGET_TOKENS, MAX_SUB_AGENT_BUDGET_TOKENS } from "../sub-agent-output.js";
import { childFanout } from "../delegation-contract.js";
import { GENERAL_ROLES, WORKER_ROSTER, findRosterWorker, helperForTask, workerBrief } from "../worker-roster.js";

/** Advisory patterns: the planner still supplies task specifications and authorized capabilities. */
export const COORDINATION_PATTERNS = [
  { id: "implementation-and-review", version: 1, description: "Implement a change, then independently verify and review it.", steps: [
    { id: "implement", depends_on: [], outcome: "Implementation and changed artifact references" },
    { id: "verify", depends_on: ["implement"], outcome: "Verification results and evidence" },
    { id: "review", depends_on: ["implement"], outcome: "Review findings and evidence" },
  ] },
  { id: "research-and-synthesis", version: 1, description: "Gather evidence, then synthesize a source-linked answer.", steps: [
    { id: "research", depends_on: [], outcome: "Findings and source references" },
    { id: "synthesize", depends_on: ["research"], outcome: "Synthesis with source references and limitations" },
  ] },
] as const;

export interface GoalTask {
  id: string;
  title: string;
  subtask_spec: string;
  /** Planner-supplied acceptance criteria; untrusted descriptions, never authority. */
  acceptance_criteria?: string[];
  /** Bounded host operations; never accepts shell or free-form code. */
  evidence_checks?: Array<{ criterion: string; operation: string }>;
  /** Existing Project Journal decisions this task depends on; references are host-revalidated. */
  decision_refs?: Array<{ id: string; revision: number }>;
  /** Stricter gate: these criteria cannot pass until the host supplies a human-review receipt. */
  human_review_required?: string[];
  assigned_role: UniversalAgentRole;
  /** Optional custom worker limits. They are intersected with the host's current catalogue at dispatch. */
  worker_tools?: string[];
  worker_skills?: string[];
  context_affinity?: "shared" | "isolated";
  agent_id?: string;
  planner?: boolean;
  /** Explicit alternatives; a verified completion can make other members unnecessary. */
  redundancy_group?: string;
  /** Scheduling hint for a shared mutable environment; host controls remain authoritative. */
  resource_keys?: string[];
  /** System One recommendation from the installed, host-approved runtime catalogue. */
  runtime_capability?: string;
  runtime_confidence?: number;
  /** Host-generated exact lock associated with the approved runtime; planner input is discarded. */
  runtime_resource_key?: string;
  /** Bounded queue priority; host caps and ages it to prevent starvation. */
  priority?: number;
  /** Host-owned depth marker for the opt-in, one-level goal expansion path. */
  expansion_depth?: number;
  file_paths: string[];
  dependencies?: string[];
  /** Host-selected, bounded blackboard peers; planner input for this field is discarded. */
  communication_recipients?: string[];
  budget_tokens: number;
}

export const MAX_GOAL_TASKS = 12;
export const MAX_GOAL_PLANNER_CHILDREN = childFanout(1, true);

/** Directed host grant set: DAG successors plus Decisions-selected peer recipients. */
export function taskCommunicationRecipients(taskId: string, tasks: readonly GoalTask[]): string[] {
  const task = tasks.find((candidate) => candidate.id === taskId);
  if (!task) throw new Error(`unknown goal task '${taskId}'`);
  return [...new Set([
    ...tasks.filter((candidate) => candidate.dependencies?.includes(taskId)).map((candidate) => candidate.id),
    ...(task.communication_recipients ?? []),
  ])];
}

export function validateGoalDag(tasks: GoalTask[]): void {
  if (tasks.length > MAX_GOAL_TASKS) throw new Error(`goal plan exceeds ${MAX_GOAL_TASKS} tasks`);
  if (!tasks.length) throw new Error("goal plan must contain at least one task");
  const ids = new Set(tasks.map((task) => task.id));
  if (ids.size !== tasks.length) throw new Error("goal task ids must be unique");
  for (const task of tasks) {
    // Name what is wrong: "invalid goal task 'x'" alone sent the planner round guessing (staging).
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(task.id)) throw new Error(`invalid goal task '${task.id}': id must be letters, digits, '.', '_' or '-' (max 64)`);
    if (!task.subtask_spec) throw new Error(`invalid goal task '${task.id}': subtask_spec (what the worker must do) is required`);
    if (!task.title || !Array.isArray(task.file_paths)) throw new Error(`invalid goal task '${task.id}': title and file_paths are required`);
    if (typeof task.assigned_role !== "string" || !task.assigned_role.trim() || task.assigned_role.length > 128) throw new Error(`task '${task.id}' has an invalid assigned_role`);
    for (const [field, value] of [["worker_tools", task.worker_tools], ["worker_skills", task.worker_skills]] as const) {
      if (value !== undefined && (!Array.isArray(value) || value.length > 32 || value.some((name) => typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_.:-]{0,180}$/.test(name)) || new Set(value).size !== value.length))
        throw new Error(`task '${task.id}' has invalid ${field}`);
    }
    if ((task.worker_tools !== undefined || task.worker_skills !== undefined) && !task.assigned_role.startsWith("custom:"))
      throw new Error(`task '${task.id}' worker limits require a custom worker role`);
    if (task.acceptance_criteria !== undefined && (!Array.isArray(task.acceptance_criteria) || task.acceptance_criteria.length < 1 || task.acceptance_criteria.length > 8 || task.acceptance_criteria.some(item => typeof item !== "string" || !item.trim() || item.length > 500))) throw new Error(`task '${task.id}' has invalid acceptance_criteria`);
    if (task.evidence_checks !== undefined && (!Array.isArray(task.evidence_checks) || task.evidence_checks.length > 8 || task.evidence_checks.some(check => !check || typeof check.criterion !== "string" || !task.acceptance_criteria?.includes(check.criterion) || typeof check.operation !== "string" || !/^(artifact\.sha256|workspace\.exists|workspace\.sha256):[^\s]{1,256}$/.test(check.operation)) || new Set(task.evidence_checks.map(check => check.criterion)).size !== task.evidence_checks.length)) throw new Error(`task '${task.id}' has invalid evidence_checks`);
    if (task.human_review_required !== undefined && (!Array.isArray(task.human_review_required) || task.human_review_required.length > 8 || task.human_review_required.some(criterion => typeof criterion !== "string" || !task.acceptance_criteria?.includes(criterion)) || new Set(task.human_review_required).size !== task.human_review_required.length)) throw new Error(`task '${task.id}' has invalid human_review_required`);
    if (task.decision_refs !== undefined && (!Array.isArray(task.decision_refs) || task.decision_refs.length > 4 || task.decision_refs.some(ref =>
      !ref || typeof ref.id !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(ref.id) || !Number.isSafeInteger(ref.revision) || ref.revision < 1
    ) || new Set(task.decision_refs.map(ref => ref.id)).size !== task.decision_refs.length)) throw new Error(`task '${task.id}' has invalid decision_refs`);
    if (task.evidence_checks !== undefined && task.evidence_checks.some(check => !task.file_paths.includes(check.operation.split(":")[1] ?? ""))) throw new Error(`task '${task.id}' evidence check paths must be declared`);
    if (!Number.isSafeInteger(task.budget_tokens) || task.budget_tokens < 1 || task.budget_tokens > MAX_SUB_AGENT_BUDGET_TOKENS) throw new Error(`task '${task.id}' budget_tokens must be within 1..${MAX_SUB_AGENT_BUDGET_TOKENS}`);
    if (task.resource_keys !== undefined && (!Array.isArray(task.resource_keys) || task.resource_keys.length > 8 || task.resource_keys.some(key => typeof key !== "string" || !/^[a-z][a-z0-9._:-]{0,95}$/.test(key)) || new Set(task.resource_keys).size !== task.resource_keys.length)) throw new Error(`task '${task.id}' has invalid resource_keys`);
    if (task.runtime_capability !== undefined && (typeof task.runtime_capability !== "string" || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(task.runtime_capability))) throw new Error(`task '${task.id}' has an invalid runtime_capability`);
    if (task.runtime_confidence !== undefined && (!Number.isFinite(task.runtime_confidence) || task.runtime_confidence < 0 || task.runtime_confidence > 1)) throw new Error(`task '${task.id}' has an invalid runtime_confidence`);
    if (task.runtime_resource_key !== undefined && (typeof task.runtime_resource_key !== "string" || !/^runtime\.[a-z-]+\.[a-f0-9]{40}$/.test(task.runtime_resource_key))) throw new Error(`task '${task.id}' has an invalid runtime_resource_key`);
    if (task.priority !== undefined && (!Number.isSafeInteger(task.priority) || task.priority < -10 || task.priority > 10)) throw new Error(`task '${task.id}' priority must be within -10..10`);
    if (task.redundancy_group !== undefined && (typeof task.redundancy_group !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(task.redundancy_group))) throw new Error(`task '${task.id}' has an invalid redundancy_group`);
    if (task.expansion_depth !== undefined && (!Number.isSafeInteger(task.expansion_depth) || task.expansion_depth < 0 || task.expansion_depth > 1)) throw new Error(`task '${task.id}' has an invalid expansion_depth`);
    for (const dependency of task.dependencies ?? []) if (!ids.has(dependency) || dependency === task.id) throw new Error(`task '${task.id}' has invalid dependency '${dependency}'`);
    if (task.communication_recipients !== undefined && (!Array.isArray(task.communication_recipients) || task.communication_recipients.length > 8 || task.communication_recipients.some(id => typeof id !== "string" || !ids.has(id) || id === task.id) || new Set(task.communication_recipients).size !== task.communication_recipients.length)) throw new Error(`task '${task.id}' has invalid communication_recipients`);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error("goal plan contains a dependency cycle");
    if (visited.has(id)) return;
    visiting.add(id); for (const dep of byId.get(id)?.dependencies ?? []) visit(dep);
    visiting.delete(id); visited.add(id);
  };
  for (const id of ids) visit(id);
  const ancestry = new Map<string, Set<string>>();
  const ancestors = (id: string): Set<string> => {
    const cached = ancestry.get(id);
    if (cached) return cached;
    const result = new Set<string>();
    for (const dependency of byId.get(id)?.dependencies ?? []) {
      result.add(dependency);
      for (const ancestor of ancestors(dependency)) result.add(ancestor);
    }
    ancestry.set(id, result);
    return result;
  };
  for (const id of ids) ancestors(id);
  const redundancyGroups = new Map<string, GoalTask[]>();
  for (const task of tasks) if (task.redundancy_group) {
    const group = redundancyGroups.get(task.redundancy_group) ?? [];
    group.push(task);
    redundancyGroups.set(task.redundancy_group, group);
  }
  for (const [groupId, members] of redundancyGroups) {
    if (members.length < 2) throw new Error(`redundancy group '${groupId}' must contain at least two tasks`);
    for (let left = 0; left < members.length; left++) for (let right = left + 1; right < members.length; right++) {
      const a = members[left]!, b = members[right]!;
      if (ancestry.get(a.id)!.has(b.id) || ancestry.get(b.id)!.has(a.id)) throw new Error(`redundancy group '${groupId}' cannot contain dependent tasks`);
    }
  }
  const communicationVisiting = new Set<string>(), communicationVisited = new Set<string>();
  const visitCommunication = (id: string): void => {
    if (communicationVisiting.has(id)) throw new Error("goal plan contains a communication cycle");
    if (communicationVisited.has(id)) return;
    communicationVisiting.add(id);
    for (const recipient of byId.get(id)?.communication_recipients ?? []) visitCommunication(recipient);
    communicationVisiting.delete(id); communicationVisited.add(id);
  };
  for (const id of ids) visitCommunication(id);
}

function normalizeTaskBudget(value: unknown, taskId: string, planBudget: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_SUB_AGENT_BUDGET_TOKENS) {
    throw new Error(`task '${taskId}' has an invalid budget_tokens`);
  }
  return Math.min(planBudget, value);
}

export function parseTasks(value: unknown, planBudget: number, nestedBudgetPool: boolean): GoalTask[] {
  if (!Array.isArray(value)) throw new Error("tasks must be an array");
  if (!Number.isSafeInteger(planBudget) || planBudget < 1 || planBudget > MAX_SUB_AGENT_BUDGET_TOKENS) throw new Error("goal_plan_budget_invalid");
  const records = value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid goal task");
    return raw as Record<string, unknown>;
  });
  const unspecifiedCount = nestedBudgetPool ? records.filter(task => task.budget_tokens === undefined).length : 0;
  const explicitBudgetTotal = nestedBudgetPool ? records.reduce((sum, task, index) => task.budget_tokens === undefined
    ? sum
    : sum + normalizeTaskBudget(task.budget_tokens, String(task.id ?? index + 1), planBudget), 0) : 0;
  if (nestedBudgetPool && explicitBudgetTotal > planBudget) throw new Error("goal_plan_budget_exceeded");
  const remainingNestedBudget = nestedBudgetPool ? planBudget - explicitBudgetTotal : 0;
  if (nestedBudgetPool && unspecifiedCount > remainingNestedBudget) throw new Error("goal_plan_budget_exhausted");
  const defaultNestedBudget = nestedBudgetPool && unspecifiedCount > 0
    ? Math.floor(remainingNestedBudget / unspecifiedCount) : planBudget;
  const tasks = records.map((task, index) => {
    if (task.redundancy_group !== undefined && typeof task.redundancy_group !== "string") {
      throw new Error(`task '${String(task.id ?? index + 1)}' has an invalid redundancy_group`);
    }
    const filePaths = Array.isArray(task.file_paths) ? task.file_paths.map(String) : [];
    const contextAffinity: GoalTask["context_affinity"] = task.context_affinity === "shared" || task.context_affinity === "isolated"
      ? task.context_affinity
      : filePaths.length > 0 ? "shared" : "isolated";
    const taskId = String(task.id ?? `task-${index + 1}`);
    // Models write the work as task/description/instructions and the name as name; accept those.
    const specText = [task.subtask_spec, task.task, task.description, task.instructions, task.goal, task.prompt]
      .find((v) => typeof v === "string" && v.trim()) as string | undefined;
    const budgetTokens = normalizeTaskBudget(task.budget_tokens === undefined ? defaultNestedBudget : task.budget_tokens, taskId, planBudget);
    const rawSpec = String(specText ?? "");
    const roleName = helperForTask(String(task.assigned_role ?? task.worker ?? task.role ?? "worker"), rawSpec);
    // A roster role gets the same brief (tools, shell, tips) as `goal delegate`, not just its tool grant.
    const rosterWorker = findRosterWorker(roleName);
    const subtaskSpec = rosterWorker && rawSpec && !rawSpec.startsWith("You are the ") ? workerBrief(rosterWorker, rawSpec) : rawSpec;
    const declaredResources = Array.isArray(task.resource_keys) ? task.resource_keys.map(String) : undefined;
    return {
      id: taskId, title: String(task.title ?? task.name ?? (rawSpec ? rawSpec.slice(0, 80) : "")),
      subtask_spec: subtaskSpec,
      ...(task.acceptance_criteria !== undefined ? { acceptance_criteria: task.acceptance_criteria as string[] } : {}),
      ...(task.evidence_checks !== undefined ? { evidence_checks: task.evidence_checks as Array<{ criterion: string; operation: string }> } : {}),
      ...(task.decision_refs !== undefined ? { decision_refs: task.decision_refs as Array<{ id: string; revision: number }> } : {}),
      ...(task.human_review_required !== undefined ? { human_review_required: task.human_review_required as string[] } : {}),
      assigned_role: roleName as UniversalAgentRole,
      ...(Array.isArray(task.worker_tools) ? { worker_tools: task.worker_tools.map(String) } : {}),
      ...(Array.isArray(task.worker_skills) ? { worker_skills: task.worker_skills.map(String) } : {}),
      context_affinity: contextAffinity,
      ...(typeof task.agent_id === "string" ? { agent_id: task.agent_id } : {}),
      ...(task.planner === true ? { planner: true } : {}),
      ...(typeof task.redundancy_group === "string" ? { redundancy_group: task.redundancy_group } : {}),
      ...(declaredResources ? { resource_keys: declaredResources } : {}),
      ...(typeof task.priority === "number" ? { priority: task.priority } : {}),
      file_paths: filePaths,
      // Models often spell this depends_on (the coordination patterns do); accept the common aliases so a
      // dependent task is not silently run in parallel without its predecessor's result.
      dependencies: taskDependencies(task),
      // Peer grants are selected by the host Decisions service after planning. Ignore
      // planner/model-supplied recipients so a plan cannot grant its own access.
      budget_tokens: budgetTokens,
    };
  });
  if (nestedBudgetPool && tasks.reduce((sum, task) => sum + task.budget_tokens, 0) > planBudget) throw new Error("goal_plan_budget_exceeded");
  validateGoalDag(tasks); return tasks;
}

const MAX_WORKER_INSTRUCTIONS = 2_000;

/** A made-up role would get every tool the bot has. Name a predefined worker, or build one with its tools. */
function requireKnownWorkers(tasks: GoalTask[]): void {
  const made = tasks.find(task => !task.planner && !task.agent_id && !GENERAL_ROLES.includes(task.assigned_role) && !findRosterWorker(task.assigned_role)
    && !(task.assigned_role.startsWith("custom:") && task.worker_tools?.length));
  if (made) throw new Error(`task '${made.id}' names an unknown worker '${made.assigned_role}'. Set assigned_role to one of ${WORKER_ROSTER.map(w => w.id).join(", ")}; if none fits, build one with: naelao workers build --name <name> --tools <op,op> --task <text>`);
}

export const goalPlanner: PrebuiltScript = {
  name: "goal-planner", domain: "orchestration", requires_tier: 2,
  description: "Persist a frontier-planned task DAG and concurrently dispatch isolated edge workers.",
  paramHints: { "engine.coordination_patterns": "List advisory, versioned coordination patterns. Instantiate tasks only when useful; patterns do not grant capabilities.", "engine.plan_and_delegate_goal": "objective and tasks required. A long plan runs in the background and its result is posted in the chat later; background: false when the person wants to wait, true when they do not. Each task: id, title, subtask_spec (give the worker a detailed outcome and constraints; let it plan with its assigned capability subset), assigned_role (the predefined worker that fits, from workers.list; only when none fits use workers.build instead of inventing a role), acceptance_criteria? (1-8 concrete outcomes, each at most 500 characters), evidence_checks? (bounded host operations only), decision_refs? (up to four {id,revision} references to currently active Project Journal decisions; host revalidates before dispatch and resume; stale references hold work for review), human_review_required? (list any acceptance criteria that require a human judgment or sign-off; these cannot pass until the host provides an approved human-review receipt), priority? (-10..10 queue preference; host applies aging), context_affinity? (shared|isolated; inferred from file_paths when omitted), resource_keys? (up to 8 shared mutable environment keys; tasks sharing one are scheduled serially within this DAG, while unrelated ready work can proceed; advisory scheduling only), redundancy_group? (explicitly mark at least two independent tasks as interchangeable investigations; the first completed-and-verified result makes the remaining group members redundant and eligible for cancellation), agent_id? (own configured worker), planner? (request a depth-2 subplanner; at most four planner children per root graph, with no deeper planner children), file_paths, dependencies?, budget_tokens up to your subscription plan's worker limit. Omit budget_tokens to use that limit. A nested planner's child-task budgets share the parent task's assigned worker-token ceiling; omitted budgets split the remaining pool across those tasks. The host Decisions service may grant bounded one-way peer blackboard sharing; the planner cannot choose recipients, and sharing never creates execution dependencies or grants authority. The host selects a subset of the worker's configured related tools and skills; selection never grants unconfigured tools. Keep dependent order intact and independent work parallel where useful. Worker model is selected by runtime policy, never by a task-supplied model id. If the result says status=incomplete or awaiting_human_input, report that state and its task failures to the user; do not invoke this operation again to repeat the same plan. Start a new plan only when the user requests a materially different task or authorizes a specific recovery." },
  operations: {
    /** NPR3: the specialist roster, one line per worker. */
    async "workers.list"() {
      return { workers: WORKER_ROSTER.map(({ id, title, use_for, tier }) => ({ id, title, use_for, tier })),
        next: "naelao workers show <id> for tools and skills; naelao workers delegate --worker <id> --task <text>. Only when none fits: naelao workers build --name <name> --tools <op,op> --instructions <text> --task <text>" };
    },
    async "workers.show"(args) {
      const worker = findRosterWorker(String(args.id ?? args.worker ?? ""));
      if (!worker) throw new Error(`unknown worker; known: ${WORKER_ROSTER.map((w) => w.id).join(", ")}`);
      return worker;
    },
    async "workers.delegate"(args, ctx) {
      const task = String(args.task ?? "").trim();
      const worker = findRosterWorker(helperForTask(String(args.worker ?? args.id ?? ""), task));
      if (!worker) throw new Error(`unknown worker; known: ${WORKER_ROSTER.map((w) => w.id).join(", ")}`);
      if (!task) throw new Error("usage: naelao workers delegate --worker <id> --task <text>");
      return ctx.run("engine.plan_and_delegate_goal", { objective: task, tasks: [{ id: "t1", title: `${worker.title}: ${task.slice(0, 80)}`,
        subtask_spec: workerBrief(worker, task), assigned_role: worker.id }] });
    },
    /** Assemble a one-off worker from Naelao tools and skills (names are checked against the installed catalog). */
    async "workers.build"(args, ctx) {
      const list = (value: unknown) => (Array.isArray(value) ? value : String(value ?? "").split(",")).map((item) => String(item).trim()).filter(Boolean);
      const name = String(args.name ?? "custom").trim().slice(0, 48) || "custom";
      const tools = list(args.tools), skills = list(args.skills), task = String(args.task ?? "").trim();
      if (!task || !tools.length) throw new Error("usage: naelao workers build --name <name> --tools <op,op> [--skills <a,b>] [--instructions <text>] --task <text>");
      const instructions = String(args.instructions ?? "").trim();
      if (instructions.length > MAX_WORKER_INSTRUCTIONS) throw new Error(`instructions are limited to ${MAX_WORKER_INSTRUCTIONS} characters`);
      // D07.8.5: without the catalogue the tool names cannot be verified, so refuse rather than accept.
      if (!ctx.commands) throw new Error("worker_tool_catalogue_unavailable");
      const unknown = tools.filter((tool) => !ctx.commands!.has(tool));
      if (unknown.length) {
        // Say which real operation names were meant. A planner on staging passed `browse`, the
        // shell spelling, and could not tell from the bare refusal that `browser.navigate` exists.
        const known = [...ctx.commands.keys()];
        const hints = unknown.map((tool) => {
          const stem = tool.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
          const close = stem.length >= 3 ? known.filter((op) => op.toLowerCase().replace(/[^a-z0-9.]/g, "").includes(stem)).slice(0, 6) : [];
          return close.length ? `${tool} (did you mean ${close.join(", ")}?)` : tool;
        });
        throw new Error(`unknown tools: ${hints.join("; ")}. Tools are operation names such as web.search; find them with: naelao tools search <query>`);
      }
      return ctx.run("engine.plan_and_delegate_goal", { objective: task, tasks: [{ id: "t1", title: `${name}: ${task.slice(0, 80)}`,
        subtask_spec: workerBrief({ title: name, tools, shell: [], skills }, task, instructions), assigned_role: `custom:${name}`,
        worker_tools: tools, worker_skills: skills }] });
    },
    async "engine.coordination_patterns"() {
      return { patterns: structuredClone(COORDINATION_PATTERNS), advisory: true };
    },
    async "engine.plan_and_delegate_goal"(args, ctx) {
      const objective = String(args.objective ?? "").trim();
      if (!objective) throw new Error("objective is required");
      // D07.8.4: an absent plan budget falls back to the free-plan entitlement, not a fixed 2,000 tokens.
      const planBudget = ctx.env.workerTokenBudget ?? getPlanLimits("free").max_worker_tokens;
      const delegationDepth = ctx.env.delegationDepth ?? 1;
      const tasks = parseTasks(args.tasks, planBudget, delegationDepth > 1);
      requireKnownWorkers(tasks);
      const plannerTasks = tasks.filter(task => task.planner === true);
      if (delegationDepth > 1 && plannerTasks.length > 0) throw new Error("goal_plan_depth_exceeded");
      const maxPlannerChildren = delegationDepth === 1 && ctx.env.delegationPlanner !== false
        ? MAX_GOAL_PLANNER_CHILDREN : childFanout(delegationDepth, ctx.env.delegationPlanner ?? true);
      if (plannerTasks.length > maxPlannerChildren) throw new Error("goal_plan_planner_fanout_exceeded");
      // R-B8: a long plan runs on its own and reports in the chat; background:false waits for it.
      const background = args.background === true || (args.background !== false && ctx.env.backgroundLongPlans === true && isLongPlan(tasks));
      if (background && delegationDepth === 1 && ctx.env.startBackgroundGoal) {
        const goalId = await ctx.env.startBackgroundGoal(objective, args.tasks);
        // Plain facts only: a receipt that reads like instructions is withheld by the injection filter.
        return { goal_id: goalId, status: "started", completed: false, terminal: true };
      }
      // Predict runtime needs against the host's current worker tools and approved runtime
      // catalogue. The model recommends only a declared capability; grants and execution remain
      // host-controlled. This replaces brittle keyword matching with task-graph classification.
      if (ctx.env.classifyPlanRuntimes) {
        try {
          const classified = await ctx.env.classifyPlanRuntimes({
            steps: tasks.map(task => ({ id: task.id, text: `${task.title}\n${task.subtask_spec}`.slice(0, 2_000), done: false, status: "pending" as const })),
            availableTools: [...(ctx.commands?.keys() ?? [])],
          });
          const byId = new Map(classified.filter(item => item.confidence >= 0.8 && item.capability).map(item => [item.stepId, item]));
          for (const task of tasks) {
            const recommendation = byId.get(task.id);
            if (!recommendation?.capability) continue;
            task.runtime_capability = recommendation.capability;
            task.runtime_confidence = recommendation.confidence;
            const resource = recommendation.resourceKey ?? `runtime.capability.${recommendation.capability.toLowerCase().replace(/[^a-z0-9.-]/g, "-")}`;
            if (recommendation.resourceKey) task.runtime_resource_key = recommendation.resourceKey;
            task.resource_keys = [...new Set([...(task.resource_keys ?? []), resource])].slice(0, 8);
            task.subtask_spec += `\nHost runtime recommendation (advisory, confidence ${recommendation.confidence.toFixed(2)}): ${recommendation.capability}. Use this only for commands that need it. Keep dependent commands in one environment/session when state must carry across commands; the runtime still enforces installed grants and availability.`;
          }
        } catch { /* Prediction is best-effort; execution does not depend on the model. */ }
      }
      const persist = ctx.env.orchestration?.persistGoalTasks;
      const spawn = ctx.env.orchestration?.spawnSubAgent;
      if (!persist || !spawn) throw new Error("goal orchestration is unavailable");
      if (!ctx.env.orchestration?.executeGoalDag) throw new Error("durable goal orchestration is unavailable");
      const dispatch = await ctx.env.orchestration.executeGoalDag(objective, tasks);
      // MS-26: a budget hold is a WAITING outcome, not a failure and not completion. Ready tasks stay
      // pending in the journal; the host resumes the same journal after the ceiling is raised.
      if (dispatch.budgetHold && tasks.some(task => dispatch.tasks[task.id]?.status !== "completed")) {
        return { objective, tasks, dispatch, status: "awaiting_budget_approval", completed: false,
          message: "The goal is awaiting budget approval: the per-goal credit ceiling would be exceeded. Unfinished tasks have NOT run. Tell the user it is waiting for an owner or admin to raise the ceiling; never report it as done.",
          context_isolation: "no_parent_conversation", max_output_tokens_per_worker: planBudget };
      }
      // A task the planner itself dropped after reading a result (D07.P16.b) is not unfinished work.
      const unfinished = tasks.filter(task => dispatch.tasks[task.id]?.status !== "completed"
        && !(dispatch.tasks[task.id]?.status === "cancelled" && dispatch.tasks[task.id]?.cancellation?.reason === "plan_revision"));
      if (unfinished.length) {
        const describe = (task: (typeof tasks)[number]): string => {
          const state = dispatch.tasks[task.id] as { status?: string; decisionReviewReason?: string; result?: { status?: string; error?: unknown } } | undefined;
          const why = [state?.decisionReviewReason ?? state?.result?.status, state?.result?.error !== undefined ? String(state.result.error) : undefined]
            .filter(Boolean).join("; ") || undefined;
          return `${task.id}=${state?.status ?? "missing"}${why ? `(${why.slice(0, 200)})` : ""}`;
        };
        // A worker that stopped for a person's approval or answer is WAITING, not failed. Reporting it as
        // a failure made the planner give up while the approval card was still open.
        const waiting = unfinished.filter(task => {
          const status = (dispatch.tasks[task.id] as { result?: { status?: string } } | undefined)?.result?.status;
          return status === "awaiting_human_input" || status === "awaiting_planner_input";
        });
        if (waiting.length === unfinished.length) {
          // A worker's gated action is already filed in Approvals. Name it so the planner points the person
          // at that card instead of writing its own question (which cannot resume the worker).
          const pendingApprovals = waiting.flatMap(task => {
            const pending = (dispatch.tasks[task.id] as { result?: { pending_approval?: { approval_id?: string; action_name?: string } } } | undefined)?.result?.pending_approval;
            return pending?.approval_id ? [`${task.id}: ${pending.action_name ?? "action"} (approval ${pending.approval_id})`] : [];
          });
          const approvalNote = pendingApprovals.length
            ? ` The approval is already filed in Approvals: ${pendingApprovals.join("; ")}. Tell the user to approve it there. Do NOT write your own question for it.`
            : "";
          return { objective, tasks, dispatch, status: "awaiting_human_input", completed: false,
            message: `Waiting on the person: ${waiting.map(describe).join(", ")}. A worker asked for approval or an answer and has NOT finished.${approvalNote} Tell the user what is waiting for them; do not retry the delegation and never report it as done.`,
            context_isolation: "no_parent_conversation", max_output_tokens_per_worker: planBudget };
        }
        // Return terminal execution state as a successful tool result rather than throwing a
        // generic Tool Error. The planner's generic error path explicitly invites retries, which
        // can create a second goal graph after a worker already failed and spend the remaining
        // run budget repeating the same work. The structured result preserves each task's status
        // and tells the planner to report failure instead of silently claiming completion.
        return {
          objective, tasks, dispatch,
          status: "incomplete", completed: false, terminal: true,
          error_code: "goal_dag_incomplete",
          message: `This plan did not complete: ${unfinished.map(describe).join(", ")}. This is the terminal result for this plan invocation. Do not call plan_and_delegate_goal again to repeat these tasks. Report the unfinished tasks and their failures honestly; do not claim completion.`,
          context_isolation: "no_parent_conversation", max_output_tokens_per_worker: planBudget,
        };
      }
      return { objective, tasks, dispatch, context_isolation: "no_parent_conversation", max_output_tokens_per_worker: planBudget };
    },
  },
};

export function taskDependencies(task: Record<string, unknown>): string[] {
  const raw = task.dependencies ?? task.depends_on ?? task.dependsOn ?? task.deps ?? task.after;
  if (typeof raw === "string") return raw.split(",").map((item) => item.trim()).filter(Boolean);
  return Array.isArray(raw) ? raw.map(String) : [];
}
