/** The public capability boundary between persistent planners and leaf workers. */
export type PlannerScope = "space" | "project";

/** Roles derived from the authenticated project roster, never a model supplied label. */
export type AssistantInteractionRole = "space_assistant" | "project_assistant" | "project_specialist" | "worker";

/** Named project agents are leaf specialists only when the trusted project roster confirms them. */
export function isNamedProjectSpecialist(input: {
  projectId?: string;
  agentId: string;
  defaultAgentId?: string | null;
  allowedAgentIds?: readonly string[] | null;
}): boolean {
  if (!input.projectId || !input.agentId) return false;
  if (input.agentId === (input.defaultAgentId ?? null)) return false;
  // Older projects can lack a default binding; the general assistant remains the safe lead.
  if (!input.defaultAgentId && input.agentId === "naelao-agent") return false;
  return input.allowedAgentIds?.includes(input.agentId) ?? false;
}

/** Installed on persistent planners; domain execution tools are granted by explicit profiles/tasks. */
export const UNIVERSAL_PLANNER_PREBUILTS = [
  "execution-environments", "goal-planner", "sub-agent", "project-coordination", "model-race", "executive-cabinet", "generative-ui", "image",
] as const;

/** The planner groups a worker never gets. `image` is not one: a worker's program may draw, transcribe or ask a model.
 *  Nor is `execution-environments`: the planner only hands work out, so a connected computer is usable only by a
 *  worker (each command and every mouse or key press is still checked against the machine's grant and approvals). */
export const PLANNER_ONLY_PREBUILTS: readonly string[] = UNIVERSAL_PLANNER_PREBUILTS.filter((name) => name !== "image" && name !== "execution-environments");

export const UNIVERSAL_AGENT_BASELINE_PREBUILTS = [
  ...UNIVERSAL_PLANNER_PREBUILTS,
  "plan",
  "attachments",
  "document-processing",
  "space-coordination",
] as const;

const UNIVERSAL_REPL_OPERATIONS = new Set([
  "Bash", "tools.search", "tools.describe",
]);

const PLANNER_OPERATIONS = new Set([
  "workers.list", "workers.show", "workers.delegate", "workers.build",
  // NPR8 typed planner tools (registered by ScriptToolSurface for planners only).
  "Read", "Glob", "Grep", "Delegate", "Discover", "Naelao", "PlannerNoShell",
  "environment.list",
  "engine.coordination_patterns",
  "engine.plan_and_delegate_goal",
  "agent.spawn",
  "agent.send",
  "model.race",
  "agent.list_models",
  "thread.list_project_agents",
  "thread.consult",
  "thread.delegate",
  "thread.list",
  "thread.read",
  "thread.search",
  // The run's own notes, kept when older tool output is cleared.
  "plan.save_state",
  // Generative UI: the planner is the bot the person talks to, so it draws the tables and charts.
  "ui.render",
  "image.generate",
  "image.view",
  "audio.speak",
  "audio.transcribe",
  "model.ask",
]);

/**
 * A persistent agent is intentionally a planner. It can inspect through the shell surface and
 * coordinate workers, but it cannot directly invoke a worker-owned domain operation. A cabinet
 * delegation is marked internally by ScriptToolSurface and is the only way a Space planner may
 * execute the cabinet worker's bounded operation.
 */
export function isPlannerOperationAllowed(scope: PlannerScope, name: string): boolean {
  if (UNIVERSAL_REPL_OPERATIONS.has(name) || PLANNER_OPERATIONS.has(name)) return true;
  // App tools run in the person's own app (AG-UI client or canvas micro-app), never on Naelao.
  if (name.startsWith("app.")) return true;
  // D09.M7.1: the bot the person talks to owns its schedules (a helper has no Project of its own to
  // schedule for). Writes still go through the approval gate and Spaces' bot rules.
  if (name.startsWith("schedule.")) return true;
  // No helper carries these: the bot the person talks to adds a client's Project and runs the partner tools
  // (spec Part 33, 33.15). Writes still go through the approval gate; Spaces checks the person and the partner.
  if (name.startsWith("partner.") || name === "project.create_from_template") return true;
  // D07.P15: every planner has a board, the Space bot included (its chats are sessions of one bot too).
  if (name === "project_journal.list_sessions" || name === "project_journal.ask_session" || name === "project_journal.tell_session" || name === "project_journal.say_in_project") return true;
  if (name === "project_journal.read_decision" || name === "project_journal.read_workspace_excerpt") return scope === "project";
  return scope === "space" && name === "delegate_to_space_worker";
}
