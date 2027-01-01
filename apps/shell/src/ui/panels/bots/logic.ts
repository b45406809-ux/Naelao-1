// What the bot panels decide without drawing anything.

import { t } from "@/lib/i18n/screens/bots";
import { dateLocale } from "@/lib/i18n/translator";
import type { AgentPolicy, BotGroupAccessPreset, DurableAgentTask, MemoryFact, Message, GoalActivity, ProjectStewardReview, RunPendingApproval, SubAgentSummary, ThreadSummary, WorkspaceFile } from "@/lib/api";

// Bots
export type Autonomy = "always" | "listed" | "granted";
export const autonomyOf = (policy: Pick<AgentPolicy, "approval_mode" | "auto_approved_actions">): Autonomy =>
  policy.approval_mode === "yolo" ? "granted" : policy.auto_approved_actions.length ? "listed" : "always";
export const autonomyPatch = (to: Autonomy, list: string[]): Partial<AgentPolicy> =>
  to === "granted" ? { approval_mode: "yolo" } : { approval_mode: "always_ask", auto_approved_actions: to === "always" ? [] : list };

export const asksBeforeCommands = (policy: AgentPolicy) => (policy.ask_before_actions ?? []).includes("Bash");
export const withCommandRule = (policy: AgentPolicy, ask: boolean) => {
  const rest = (policy.ask_before_actions ?? []).filter((action) => action !== "Bash");
  return ask ? [...rest, "Bash"] : rest;
};

export const words = (text: string) => [...new Set(text.split(/[,\n]/).map((item) => item.trim()).filter(Boolean))];

/** An invited bot's owner may give what was asked for, or less. */
export function presetChoices(asked: BotGroupAccessPreset): BotGroupAccessPreset[] {
  if (asked === "full") return ["read_only", "shared_files", "full"];
  if (asked === "shared_files") return ["read_only", "shared_files"];
  if (asked === "edit_named_target") return ["read_only", "edit_named_target"];
  return ["read_only"];
}
export const PRESET_LABEL: Record<BotGroupAccessPreset, string> = { get read_only() { return t("bots.pr.read_only"); }, get shared_files() { return t("bots.pr.shared_files"); }, get edit_named_target() { return t("bots.pr.edit_named_target"); }, get full() { return t("bots.pr.full"); } };

export function reviewText(review: ProjectStewardReview): string {
  const find = (kind: ProjectStewardReview["evidence"][number]["kind"]) => review.evidence.find((item) => item.kind === kind);
  const failures = find("routine_failures")?.count ?? 0, stuck = find("blocked_tasks")?.count ?? 0, days = find("inactivity")?.days ?? 0;
  switch (review.recommendation) {
    case "inspect_routine": return failures ? t("bots.rv.failed", { count: failures, n: failures }) : t("bots.rv.keeps");
    case "review_blocked_work": return stuck ? t("bots.rv.stuck", { count: stuck, n: stuck }) : t("bots.rv.stuckSome");
    case "inspect_extension_health": return t("bots.rv.app");
    default: return days ? t("bots.rv.idle", { count: days, n: days }) : t("bots.rv.quiet");
  }
}

export const sessionsThisWeek = (threads: ThreadSummary[], botId: string, now = Date.now()) =>
  threads.filter((thread) => thread.project_id === botId && now - Date.parse(thread.updated_at) < 7 * 86_400_000).length;

// Sessions
export function byDay<T extends { updated_at: string }>(items: T[], now = new Date()): Array<{ label: string; items: T[] }> {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const yesterday = new Date(start); yesterday.setDate(yesterday.getDate() - 1);
  const out: Array<{ label: string; items: T[] }> = [{ label: t("bots.today"), items: [] }, { label: t("bots.yesterday"), items: [] }, { label: t("bots.earlier"), items: [] }];
  for (const item of items) {
    const at = new Date(item.updated_at);
    out[at >= start ? 0 : at >= yesterday ? 1 : 2]!.items.push(item);
  }
  return out.filter((section) => section.items.length > 0);
}
export function shortTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString(dateLocale(), { hour: "numeric", minute: "2-digit" }) : at.toLocaleDateString(dateLocale(), { day: "numeric", month: "short" });
}

// Memory
export const memoryText = (fact: MemoryFact) => typeof fact.value === "string" ? fact.value : JSON.stringify(fact.value);
export function filterMemory(memory: MemoryFact[], search: string): MemoryFact[] {
  const needle = search.trim().toLowerCase();
  return needle ? memory.filter((fact) => `${fact.key} ${memoryText(fact)}`.toLowerCase().includes(needle)) : memory;
}
export const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const minutesOf = (clock: string) => { const [hours = 0, minutes = 0] = clock.split(":").map(Number); return hours * 60 + minutes; };

// Models
/** Models we never offer (owner rule). */
export const offered = (model: string) => !/(^|\/)(cloudflare\/|@cf\/)/i.test(model);

// Brief
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
export const fileName = (path: string) => path.split("/").pop() || path;
export const imageType = (path: string) => IMAGE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
export const visibleFiles = <T extends { path: string }>(files: T[]) => files.filter((file) => !file.path.split("/").some((part) => part.startsWith(".")));
/** Newest first; hidden and internal files never become the brief. */
export const briefCandidates = (files: WorkspaceFile[]) => visibleFiles(files).sort((a, b) => Date.parse(b.uploaded) - Date.parse(a.uploaded));
export function decodeText(file: { content?: string; encoding?: string }): string | null {
  if (typeof file.content !== "string") return null;
  if (file.encoding !== "base64") return file.content;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0))); } catch { return null; }
}

// Helpers and tasks
export type RingState = "running" | "done" | "failed" | "waiting";
const STATES: Record<string, [RingState, () => string]> = (() => {
  const next = () => t("bots.st.next"), working = () => t("bots.st.working"), needsYou = () => t("bots.st.needsYou"), done = () => t("bots.st.done"), stopped = () => t("bots.st.stopped");
  return {
    queued: ["waiting", next], pending: ["waiting", next], processing: ["running", working], running: ["running", working], verifying: ["running", () => t("bots.st.checking")], cancelling: ["running", () => t("bots.st.stopping")],
    awaiting_approval: ["waiting", needsYou], awaiting_human_input: ["waiting", needsYou], awaiting_planner_input: ["waiting", () => t("bots.st.waiting")], interrupted: ["waiting", () => t("bots.st.interrupted")], blocked: ["waiting", () => t("bots.st.blocked")],
    needs_review: ["waiting", () => t("bots.st.check")], done: ["done", done], complete: ["done", done], completed: ["done", done], terminated: ["failed", stopped], failed: ["failed", () => t("bots.st.failed")], cancelled: ["failed", stopped], stopped: ["failed", stopped],
  };
})();
export function workState(status: string): { ring: RingState; label: string } {
  const known = STATES[status];
  return known ? { ring: known[0], label: known[1]() } : { ring: "waiting", label: status.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase()) };
}
export const canStop = (status: string) => ["running", "awaiting_planner_input", "awaiting_human_input", "interrupted"].includes(status);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const short = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : undefined;
const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value : value ? [value] : []).filter(isRecord);

export function taskOutcome(task: Pick<DurableAgentTask, "error" | "result" | "status">): string {
  if (task.error) return task.error.slice(0, 400);
  if (typeof task.result === "string") return task.result.slice(0, 400);
  if (isRecord(task.result)) for (const key of ["final_answer", "summary", "message", "answer"]) { const text = short(task.result[key], 400); if (text) return text; }
  return "";
}
export function taskRequests(task: Pick<DurableAgentTask, "result">): RunPendingApproval[] {
  if (!isRecord(task.result)) return [];
  const result = task.result;
  return ["pending_approval", "deferred_approvals", "pending_question"].flatMap((key) => list(result[key]).flatMap((item): RunPendingApproval[] => {
    const id = short(item.approval_id, 161) ?? short(item.question_id, 161) ?? "";
    if (!id || id.length > 160) return [];
    const question = short(item.question, 2000);
    const options = Array.isArray(item.options) ? item.options.filter((option): option is string => typeof option === "string").slice(0, 12) : [];
    return [{
      approval_id: id, action_name: short(item.action_name, 160) ?? (key === "pending_question" ? "question" : "action"),
      ...(isRecord(item.params) ? { params: item.params } : {}), ...(typeof item.expires_at === "number" ? { expires_at: item.expires_at } : {}),
      ...(typeof item.question_id === "string" ? { question_id: item.question_id } : {}), ...(question ? { question } : {}), ...(options.length ? { options } : {}),
    }];
  }));
}
export function taskFiles(task: Pick<DurableAgentTask, "result">): Array<{ id: string; name: string; type?: string }> {
  if (!isRecord(task.result)) return [];
  return list(task.result.created_artifacts).flatMap((item) => {
    const id = short(item.artifact_id, 161), name = short(item.filename, 256)?.trim();
    if (!id || !/^[A-Za-z0-9._:-]{1,160}$/.test(id) || !name || name.length > 255) return [];
    return [{ id, name, ...(typeof item.content_type === "string" ? { type: item.content_type.slice(0, 200) } : {}) }];
  }).slice(0, 20);
}
export function taskCalls(task: Pick<DurableAgentTask, "result">): Array<{ key: string; name: string; ok: boolean }> {
  if (!isRecord(task.result)) return [];
  return list(task.result.host_actions).flatMap((item) => typeof item.tool_name === "string" && (item.call_status === "succeeded" || item.call_status === "failed")
    ? [{ key: `${String(item.sequence)}:${item.tool_name}`, name: item.tool_name.slice(0, 160), ok: item.call_status === "succeeded" }] : []).slice(0, 40);
}
/** A later page never replaces what a refresh already knows. */
export function mergeTasks(before: DurableAgentTask[], next: DurableAgentTask[], now = Date.now()): DurableAgentTask[] {
  const all = new Map(before.filter((task) => Date.parse(task.expires_at) > now).map((task) => [task.task_id, task]));
  for (const task of next) all.set(task.task_id, task);
  return [...all.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.task_id.localeCompare(a.task_id));
}

const GUIDED_LIMITS = "Use only information the user provides in this conversation and knowledge explicitly available in this user's own Space. State uncertainty, identify missing sources, and ask before taking actions. Do not claim professional credentials, regulatory compliance, or access to a template creator's private data.";
export interface HelperDraft { name: string; job: string; instructions: string; guided: boolean; expertise: string; audience: string; workflow: string; limits: string }
export function helperInstructions(draft: HelperDraft): string {
  if (!draft.guided) return draft.instructions.trim();
  return [
    `You are a domain worker for ${draft.name.trim()}.`,
    `Domain expertise supplied by the creator:\n${draft.expertise.trim()}`,
    `Intended audience and outcome:\n${draft.audience.trim()}`,
    `Workflow to follow:\n${draft.workflow.trim()}`,
    `Safety limits and escalation rules:\n${draft.limits.trim()}`,
    GUIDED_LIMITS,
  ].join("\n\n");
}
export const helperReady = (draft: HelperDraft) => Boolean(draft.name.trim()) && (draft.guided ? [draft.expertise, draft.audience, draft.workflow, draft.limits].every((text) => text.trim()) : Boolean(draft.instructions.trim()));

// Settings
/** What the bot may run on, from least to most. Each step includes the ones before it. */
export const TOOL_LEVELS: readonly string[] = Object.defineProperties(new Array<string>(6), Object.fromEntries((["files", "scripts", "jobs", "read", "click", "computer"] as const).map((key, at) => [at, { enumerable: true, get: () => t(`bots.tl.${key}`) }])));
export const sameTopic = <T extends { topicKey: string }>(items: T[], one: { topicKey: string }): T[] => items.filter((item) => item.topicKey === one.topicKey);
/** The server files a fact under a dotted key; people only write the fact. */
export function factKey(label: string): string {
  if (!label.trim()) return "";
  const words = label.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "");
  return (/^[a-z]/.test(words) ? words : `fact.${words}`).slice(0, 96).replace(/\.+$/, "");
}
const USAGE_LABEL: Record<string, string> = { get llm() { return t("bots.u.thinking"); }, get llm_tokens() { return t("bots.u.thinking"); }, get model_tokens() { return t("bots.u.thinking"); } };
export const usageLabel = (kind: string) => USAGE_LABEL[kind] ?? kind.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
const PAYER: Record<string, string> = { get plan_quota() { return t("bots.pay.plan"); }, get platform() { return t("bots.pay.naelao"); } };
export const payerLabel = (payer: string) => PAYER[payer] ?? "";

/** Sessions with more than one bot. The old kind disappears once the Space turned old sharing off. */
export const sharedSessions = (threads: ThreadSummary[], oldRetired: boolean) =>
  threads.filter((thread) => (thread.bot_group_members?.length ?? 0) >= 1 || (!oldRetired && (thread.group_project_ids?.length ?? 0) >= 2));

/** A helper's answer in words, whatever shape it was saved in. */
export function resultText(result: string | null | undefined): string {
  if (!result) return "";
  try { const parsed: unknown = JSON.parse(result); return isRecord(parsed) ? taskOutcome({ error: null, status: "complete", result: parsed }) || t("bots.finished") : String(parsed); } catch { return result.slice(0, 8000); }
}

/** Every bot in a session, the leading one first. */
export const sessionBots = (thread: ThreadSummary): string[] =>
  [...new Set([thread.viewer_group_bot_ids?.[0], thread.group_host_bot_id, thread.project_id, ...(thread.bot_group_members ?? []).map((one) => one.bot_id), ...(thread.group_project_ids ?? [])].filter((id): id is string => Boolean(id)))];
export const factSentence = (row: { entity: string; relation: string; attribute: string }) => `${row.entity} ${row.relation.replaceAll("_", " ")} ${row.attribute}`.replace(/^./, (first) => first.toUpperCase());
export const skillName = (name: string) => name.replaceAll(/[-_]+/g, " ").trim().replace(/^./, (first) => first.toUpperCase());

export interface MadeFile { id: string; name: string; type?: string; at: string }
/** Files the bot handed over in this chat, newest first. */
export function filesFromChat(messages: Message[]): MadeFile[] {
  const found = new Map<string, MadeFile>();
  for (const message of messages) {
    const add = (id: unknown, name: unknown, type: unknown) => {
      if (typeof id === "string" && typeof name === "string" && !found.has(id)) found.set(id, { id, name, at: message.created_at, ...(typeof type === "string" ? { type } : {}) });
    };
    for (const event of message.metadata?.widget_events ?? []) if (event.version === 1 && event.type === "artifact.created") add(event.data.artifact_id, event.data.filename, event.data.content_type);
    for (const item of message.metadata?.created_artifacts ?? []) add(item.artifact_id, item.filename, item.content_type);
  }
  return [...found.values()].sort((a, b) => b.at.localeCompare(a.at));
}
/** "tender-brief_v2.md" reads as "Tender brief v2". */
export const niceName = (path: string) => skillName(fileName(path).replace(/\.[a-z0-9]{1,8}$/i, "")) || fileName(path);

const FINAL = new Set(["complete", "completed", "failed", "cancelled", "stopped"]);
export const isActive = (status: string) => !FINAL.has(status);
/** One line on work that was split between several helpers. */
export function teamwork(task: Pick<DurableAgentTask, "coordination_summary">): string {
  const sum = task.coordination_summary;
  if (!sum || sum.task_count === 0) return "";
  const stuck = sum.escalation_count + (sum.verification_review_count ?? 0);
  return t("bots.split", { count: sum.task_count, n: sum.task_count, details: [t("bots.tw.done", { count: sum.statuses.completed }), sum.statuses.running && t("bots.tw.running", { count: sum.statuses.running }), sum.statuses.failed && t("bots.tw.failed", { count: sum.statuses.failed }), stuck && t("bots.tw.check", { count: stuck })].filter(Boolean).join(", ") });
}
/** The part of a model's address a person would recognise. */
export const modelName = (id: string) => (id.split("/").pop() ?? id).replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase());
/** The first plain words of a document, for a small panel. */
export const glimpse = (text: string) => text.split("\n").filter((line) => !/^\s*([#|]|---)/.test(line)).join(" ").replace(/(^|\s)[->]\s/g, " ").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().slice(0, 220);

/** One box in the tree of who is working: a worker, or a planned step no worker has started yet. */
export interface WorkNode { id: string; title: string; status: string; note: string; after: string[]; helper: SubAgentSummary | null; children: WorkNode[] }
/** One planner turn and everything under it. */
export interface WorkTree { runId: string; status: string; nodes: WorkNode[] }

/** A worker's own helpers name it as their parent run; everyone else hangs under the planner of that turn. */
export function workTrees(helpers: readonly SubAgentSummary[], goals: readonly GoalActivity[]): WorkTree[] {
  const ordered = [...helpers].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const nodes = new Map<string, WorkNode>(ordered.map((one) => [one.id, { id: one.id, title: one.goal, status: one.status, // A progress note is only true while the worker is at it; afterwards the words and the icon both come from its status.
    note: one.error || (canStop(one.status) ? one.progress_note : "") || "", after: [], helper: one, children: [] }]));
  const trees = new Map<string, WorkTree>();
  const treeOf = (runId: string) => { let tree = trees.get(runId); if (!tree) { tree = { runId, status: "", nodes: [] }; trees.set(runId, tree); } return tree; };
  for (const one of ordered) {
    const node = nodes.get(one.id)!, parent = one.parent_run_id === one.id ? undefined : nodes.get(one.parent_run_id ?? "");
    if (parent) parent.children.push(node); else treeOf(one.parent_run_id ?? "").nodes.push(node);
  }
  for (const goal of goals) {
    const workerOf = (task: GoalActivity["tasks"][number]) => nodes.get(task.workerId ?? "") ?? nodes.get(`${goal.id}:${task.id}`);
    const started = goal.tasks.map((task) => workerOf(task)).find(Boolean);
    const tree = started ? trees.get(started.helper?.parent_run_id ?? "") : undefined;
    for (const task of goal.tasks) {
      const after = task.dependencies.map((id) => goal.tasks.find((other) => other.id === id)?.title ?? "").filter(Boolean);
      const worker = workerOf(task);
      if (worker) { worker.title = worker.helper?.role ? `${worker.helper.role}: ${task.title}` : task.title; worker.after = after; }
      // Steps still waiting for their turn are part of the picture; without a started sibling there is no turn to put them under.
      else if (tree && ["pending", "queued", "blocked"].includes(task.status)) tree.nodes.push({ id: `${goal.id}:${task.id}`, title: task.title, status: task.status, note: "", after, helper: null, children: [] });
    }
  }
  const all = (list: WorkNode[]): WorkNode[] => list.flatMap((node) => [node, ...all(node.children)]);
  for (const tree of trees.values()) {
    const statuses = all(tree.nodes).map((node) => node.status);
    tree.status = statuses.some((status) => canStop(status) || ["queued", "pending"].includes(status)) ? "running"
      : statuses.some((status) => status === "failed") ? "failed" : "completed";
  }
  return [...trees.values()].reverse();
}
