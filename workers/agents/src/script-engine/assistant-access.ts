/**
 * F-36 enforcement — the runtime half of the assistant per-user permission clamp.
 *
 * The clamp itself (what role an assistant EFFECTIVELY has in a project when acting on behalf
 * of user U — never more than U's own `project_members` role, further clamped by that row's
 * `assistant_mode`) is defined and computed in exactly one place: SpaceDO's
 * `resolveAssistantEffectiveRole` (workers/spaces/src/do/SpaceDO.ts), exposed over
 * `GET /spaces/:spaceId/projects/:projectId/assistant-access?user_id=U`. This module is the
 * agents-worker side that makes the clamp REAL at runtime — before this pass the clamp existed
 * but nothing in workers/agents ever consulted it, so an assistant acting for a `read_only`
 * or `none`-clamped user ran with full space-scoped authority anyway.
 *
 * Two enforcement pieces live here (both pure — the DO wires them):
 *
 * 1. `isReadSafeOperation` — what "read-only" means at the six-op script surface. A `viewer`
 *    effective role allows script.read / script.find and the prebuilt operations on the
 *    explicit allowlist below; it refuses script.create / update / delete, every stored
 *    (agent-authored) script — arbitrary code is assumed mutating — and any prebuilt op NOT
 *    on the list. Deliberately a small explicit allowlist over Naelao's own op names (the
 *    same posture as payment credential policy): fail closed, so a new
 *    prebuilt op is write-gated until someone consciously classifies it as read-safe. This is
 *    enforced structurally in ScriptToolSurface (the maxTier precedent), not by prompt text.
 *
 * 2. `resolveAssistantApprovalPlan` — the approval-policy intersection. The space-wide
 *    `assistant_policy` (always_ask / yolo) was previously applied identically no matter WHO
 *    the assistant was acting for, so an owner flipping the space to `yolo` granted un-gated
 *    autonomy even to runs made on behalf of a viewer or a product end user. Now `yolo` only
 *    fully applies when the acting caller could self-authorize everything anyway (the space
 *    owner/admin — the roles that can edit the policy itself) or when there is NO human caller
 *    at all (cron / trigger / webhook wakes, which never set x-naelao-role: the autonomous
 *    operation the owner explicitly configured yolo FOR). Any other verified caller role
 *    (editor/viewer builders, product_end_user, agent API keys) downgrades yolo to the
 *    always_ask posture: everything gated except the policy's own auto_approved_actions.
 *    Fails closed by construction — an unrecognized role string downgrades.
 */

import type { ApprovalMode } from "./loop.js";
import { APP_LISTINGS, APP_READ_ACTION } from "./app-reads.js";
import { DESKTOP_INPUT, DESKTOP_LOOK } from "./desktop-approval.js";

export type AssistantEffectiveRole = "owner" | "editor" | "viewer";

/**
 * Prebuilt operations a `viewer`-clamped run may execute: reads with no side effect beyond
 * observation. Everything else — including ops that LOOK read-adjacent but drive an external
 * effect (browser.navigate can submit a GET with side effects, mcp `call` invokes an external
 * tool, local.read_file reads a granting user's machine) — is refused under the clamp.
 */
export const READ_SAFE_PREBUILT_OPS: ReadonlySet<string> = new Set([
  "runtime.list", "runtime.find", "environment.list",
  "mail.identity", "mail.inbox", "mail.read",
  "phone.status", "phone.inbox", "phone.read", "phone.actions",
  "skill.demo.list", "skill.demo.read",
  // r2-workspace (bare op names)
  "read_file",
  "list_directory",
  "stat_file",
  // search_file was a pure read the same class as read_file/list_directory but was never added
  // here — found while adding the REPL-primitive reads below.
  "search_file",
  // Claude-Code-shaped REPL primitives (r2-workspace.ts) — Read/Grep/Glob are reads; Edit/Write
  // mutate and Bash executes, so neither is on this list.
  "Read",
  "Grep",
  "Glob",
  // file-manager (diff/history are reads; append/patch mutate)
  "file.diff",
  "file.history",
  // generative-ui only draws a validated component in the person's own chat.
  "ui.render",
  "image.generate",
  "image.view",
  "audio.speak",
  "audio.transcribe",
  "model.ask",
  // web-search (bare op names — SSRF-guarded reads of the public web via the knowledge worker)
  "search",
  "fetch_page",
  "extract_content",
  // knowledge-base
  "knowledge.search",
  "knowledge.search_brief",
  // document.partition is host-local preparation; these three operations transmit document
  // content to a configured external model and consume provider budget, so a read-only role
  // must not gain that egress/cost authority merely from the operation's verb.
  "document.partition",
  // memory / fabric / wiki recall (remember/forget/record/upsert mutate)
  "memory.recall",
  "fabric.recall",
  "fabric.brief",
  "wiki.lookup",
  "wiki.search",
  // mcp-connector (bare op names — listing is read-safe; register/call are not)
  "list_servers",
  "list_tools",
  // status/list reads across the catalogue
  "lock.status",
  "workspace.list",
  "workflow.status",
  "workflow.extensions",
  "project.list",
  "agent.list",
  "local.status",
  // tools.search/tools.describe (ScriptToolSurface, progressive tool disclosure) — pure metadata
  // lookups over whatever is already enabled, no side effect of any kind.
  "tools.search",
  "tools.describe",
  // tasks.ts (AVOS plan step 4) — listing the project's task DAG is a pure read; create/start/
  // complete/block are structural writes and stay off this list.
  "task.list",
  // plan.ts — the run-scoped checklist. Every plan op is safe-by-construction: it only organizes
  // THIS run's own plan state (no external side effect, no money, no outside reach), so even a
  // read-only-clamped run may use it to plan and track its own work.
  "plan.set",
  "plan.add_step",
  "plan.complete_step",
  "plan.status",
  "plan.save_state",
  "agent.list_workers",
  // D07.P15: read the activity board and summarise another session; the summary call is held against the run's
  // budget and capped per run, and nothing in either operation writes, wakes or sends.
  "project_journal.list_sessions",
  "project_journal.ask_session",
  // Listing this bot's schedules reads only; creating or changing one is a write and stays off.
  "schedule.list",
  "package.inspect",
  "plan.clear",
]);

export function isReadSafeOperation(name: string): boolean {
  return READ_SAFE_PREBUILT_OPS.has(name);
}

/** Space-level roles that can edit the assistant policy itself — the only callers whose
 *  presence doesn't downgrade `yolo` (they could self-authorize any gated action anyway). */
const YOLO_SELF_AUTHORIZING_ROLES: ReadonlySet<string> = new Set(["owner", "admin"]);

export interface AssistantApprovalPlan {
  requiresApprovalFor: string[];
  approvalMode: ApprovalMode;
}

/** Autonomous service wakes have no human actor from whom to inherit the Space's broad `yolo`
 * allowlist. Keep explicitly read-safe operations available, but require the existing
 * exact-action HITL path for every other operation. */
export function restrictAutonomousServiceApprovalPlan(
  plan: AssistantApprovalPlan,
  autonomousServiceRun: boolean,
  availableActions: readonly string[],
  ownerApprovedActions: readonly string[] = [],
  /** Core tools such as Bash are not prebuilt operations, so these are listed whether or not one is "available". */
  alwaysUnasked: readonly string[] = [],
): AssistantApprovalPlan {
  if (!autonomousServiceRun) return plan;
  const explicitlyApproved = new Set(ownerApprovedActions);
  return {
    approvalMode: "gate_unless_listed",
    requiresApprovalFor: [...new Set([...availableActions.filter(action => isReadSafeOperation(action) || explicitlyApproved.has(action)), ...alwaysUnasked])].sort(),
  };
}

/** Actions that run without approval by default; a user opts back in via `ask_before_actions`. */
// Delegate only hands a task to a worker; every tool the worker then uses is gated on its own, so
// asking before the hand-off added a click to every multi-step job without protecting anything.
// Edit/Write change only the run's own workspace files, which trusted Bash already writes (a heredoc
// does the same thing), so asking for them only added clicks: a writer saving the requested tour.md
// asked three times in one staging run.
// tell_session and say_in_project reach only the person's own sessions and projects, on their request; an
// autonomous wake still asks.
export const DEFAULT_TRUSTED_ACTIONS: readonly string[] = [
  // Not the input itself: the gate still asks for the first one and checks what each later one would do.
  DESKTOP_INPUT,
  "Bash", "Edit", "Write", "Delegate", "engine.plan_and_delegate_goal", "agent.spawn", "agent.send",
  "project_journal.tell_session", "project_journal.say_in_project",
  // Only saves a draft: nothing is installed until a person has seen what it can access and added it.
  "extension.draft",
  // Reading how a job the person already approved is doing changes nothing; asking each time stopped the bot from
  // ever reporting a long job's output.
  "environment.status", "tunnel.status",
  // Browser use needs no approval (owner, 2026-12-24); a user opts back in via `ask_before_actions`, and autonomous wakes still ask.
  ...["connections", "navigate", "observe", "click", "type", "select", "scroll", "press", "extract", "screenshot", "see", "reflex", "close"].map((operation) => "browser." + operation)];

/** Lookups that never need a click. Kept apart from READ_SAFE_PREBUILT_OPS, which also sets what a viewer
 * may run and what an unattended wake may do; this list widens neither. */
export const UNASKED_READS: readonly string[] = [APP_READ_ACTION, ...APP_LISTINGS, DESKTOP_LOOK,
  "mail.verification.status", "phone.verification.status",
  // Health facts and credits that clients agreed to share.
  "partner.clients", "attachment.list", "attachment.inspect", "attachment.read",
  "shared_read_file", "shared_list_directory", "knowledge.deletion_status", "artifacts.list", "artifacts.get", "approvals.list", "agent.list_models",
  "project_journal.read", "project_journal.read_decisions", "project_journal.read_decision", "project_journal.read_workspace_excerpt", "project_journal.read_guide",
  "subspace.blackboard.read", "coordination.list_facts", "conversation.read", "conversation.search",
  "project.tasks", "project.apps", "project.app_tools", "project.pull_request.diff", "project.upstream.status", "project.mcp_list_tools",
  "thread.list", "thread.read", "thread.search", "thread.list_project_models", "thread.list_project_agents",
  "skill.health", "skill.inspect", "tunnel.list", "tunnel.inspect", "agent37.list",
  "workers.list", "workers.show", "engine.coordination_patterns", "task_blackboard.read", "task_blackboard.recipients"];

/** What a scheduled run does without asking, as a chat does: lookups, the sandbox shell and its own files.
 * The shell's own guards still apply (platform commands, sending data out and private text each ask), and so does
 * anything the owner asked to approve. Sending, paying, changing outside data and deleting are not here. */
export const SCHEDULED_RUN_UNASKED: readonly string[] = [...UNASKED_READS, "Read", "Glob", "Grep", "Discover",
  "Bash", "Edit", "Write", "Delegate", "agent.spawn", "environment.status", "tunnel.status",
  // A note to the person's own chats stays inside Naelao. Stopping their work is refused to a run with no person.
  "project_journal.tell_session"];

/**
 * Intersect the space-wide assistant policy with the verified acting caller's role
 * (`x-naelao-role`, set by naelao-router from verified claims; `undefined` for internal/system
 * wakes, which never set it). See the module doc — yolo applies fully only for system wakes
 * and owner/admin callers; everyone else keeps the always_ask posture.
 */
export function resolveAssistantApprovalPlan(
  policy: { approval_mode: "always_ask" | "yolo"; auto_approved_actions: string[]; ask_before_actions?: string[] } | null,
  callerRole: string | undefined,
  /**
   * The caller's role in THIS business, when they're a product end user.
   *
   * Without this, an end user always downgraded yolo — which was right when a product_end_user
   * meant "a customer of the business", and wrong once they could be its owner. A business owner
   * who flipped their own business to autonomous still had every action gated, and there was no
   * approver but themself: the same owner-locked-out-of-their-own-business bug items 79 and 90
   * fixed at the route and UI layers, one layer deeper. Resolved server-side from
   * business_memberships, never client-supplied.
   */
  spaceRole?: string | undefined
): AssistantApprovalPlan {
  const selfAuthorizing =
    callerRole === undefined ||
    YOLO_SELF_AUTHORIZING_ROLES.has(callerRole) ||
    // A plain member is still downgraded: yolo is the owner's choice about their own business,
    // not a grant to everyone who can talk to it.
    (callerRole === "product_end_user" && spaceRole !== undefined && YOLO_SELF_AUTHORIZING_ROLES.has(spaceRole));

  const yoloApplies = policy?.approval_mode === "yolo" && selfAuthorizing;
  const askBefore = Array.isArray(policy?.ask_before_actions) ? policy.ask_before_actions : [];
  if (yoloApplies) {
    // Actions the user explicitly opted back into approval still ask, even in yolo.
    return { requiresApprovalFor: [...askBefore], approvalMode: "gate_listed" };
  }
  const askSet = new Set(askBefore);
  // Read-only operations (Read/Glob/Grep, list/read files, web search...) cannot change anything, so
  // they never needed a person's click; a worker used to stop for approval before every Glob.
  const allow = new Set<string>([...(policy?.auto_approved_actions ?? []), ...DEFAULT_TRUSTED_ACTIONS, ...READ_SAFE_PREBUILT_OPS, ...UNASKED_READS]);
  // Asking first about `mcp.call` covers its read-only calls too.
  if (askSet.has("mcp.call")) askSet.add(APP_READ_ACTION);
  if (askSet.has("environment.screen")) askSet.add(DESKTOP_LOOK);
  if (askSet.has("environment.screen_input")) askSet.add(DESKTOP_INPUT);
  return {
    requiresApprovalFor: [...allow].filter((action) => !askSet.has(action)),
    approvalMode: "gate_unless_listed",
  };
}

/** Default-trusted actions that send something or change something outside the run's own sandbox. */
const STRANGER_ASKS: ReadonlySet<string> = new Set(["browser.click", "browser.type", "browser.select", "browser.press",
  "project_journal.tell_session", "project_journal.say_in_project", DESKTOP_INPUT]);

/** Spec P29.03: "never ask" and earlier auto-approvals do not cover a run a stranger's email or message started. */
export function askFirstPolicy<T extends { approval_mode: "always_ask" | "yolo"; auto_approved_actions: string[] } | null>(policy: T): T {
  return (policy ? { ...policy, approval_mode: "always_ask", auto_approved_actions: [] } : policy) as T;
}

export function restrictStrangerApprovalPlan(plan: AssistantApprovalPlan, stranger: boolean): AssistantApprovalPlan {
  if (!stranger || plan.approvalMode !== "gate_unless_listed") return plan;
  return { ...plan, requiresApprovalFor: plan.requiresApprovalFor.filter((action) => !STRANGER_ASKS.has(action)) };
}

/** Actions already granted to a run: dropped from a gated list, added to a trusted one. */
export function withGranted(plan: ReturnType<typeof resolveAssistantApprovalPlan>, granted: readonly string[]): ReturnType<typeof resolveAssistantApprovalPlan> {
  if (granted.length === 0) return plan;
  return { ...plan, requiresApprovalFor: plan.approvalMode === "gate_listed"
    ? plan.requiresApprovalFor.filter((action) => !granted.includes(action))
    : [...new Set([...plan.requiresApprovalFor, ...granted])] };
}
