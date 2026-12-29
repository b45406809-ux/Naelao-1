// What the bot panels decide without drawing anything.

import type { AgentPolicy, BotGroupAccessPreset, DurableAgentTask, MemoryFact, ProjectStewardReview, RunPendingApproval, ThreadSummary, WorkspaceFile } from "@/lib/api";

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
export const PRESET_LABEL: Record<BotGroupAccessPreset, string> = { read_only: "Read only", shared_files: "Shared files", edit_named_target: "Edit one file", full: "Everything in the project" };

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export function reviewText(review: ProjectStewardReview): string {
  const find = (kind: ProjectStewardReview["evidence"][number]["kind"]) => review.evidence.find((item) => item.kind === kind);
  const failures = find("routine_failures")?.count ?? 0, stuck = find("blocked_tasks")?.count ?? 0, days = find("inactivity")?.days ?? 0;
  switch (review.recommendation) {
    case "inspect_routine": return failures ? `A scheduled run failed ${plural(failures, "time")}` : "A scheduled run keeps failing";
    case "review_blocked_work": return stuck ? `${plural(stuck, "task")} stuck` : "Some work is stuck";
    case "inspect_extension_health": return "One of its apps stopped working";
    default: return days ? `Nothing to do for ${plural(days, "day")}` : "It has been quiet for a while";
  }
}

export const sessionsThisWeek = (threads: ThreadSummary[], botId: string, now = Date.now()) =>
  threads.filter((thread) => thread.project_id === botId && now - Date.parse(thread.updated_at) < 7 * 86_400_000).length;

// Sessions
export function byDay<T extends { updated_at: string }>(items: T[], now = new Date()): Array<{ label: string; items: T[] }> {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const yesterday = new Date(start); yesterday.setDate(yesterday.getDate() - 1);
  const out: Array<{ label: string; items: T[] }> = [{ label: "Today", items: [] }, { label: "Yesterday", items: [] }, { label: "Earlier", items: [] }];
  for (const item of items) {
    const at = new Date(item.updated_at);
    out[at >= start ? 0 : at >= yesterday ? 1 : 2]!.items.push(item);
  }
  return out.filter((section) => section.items.length > 0);
}
export function shortTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : at.toLocaleDateString(undefined, { day: "numeric", month: "short" });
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
const STATES: Record<string, [RingState, string]> = {
  queued: ["waiting", "Next"], pending: ["waiting", "Next"], processing: ["running", "Working"], running: ["running", "Working"], verifying: ["running", "Checking"], cancelling: ["running", "Stopping"],
  awaiting_approval: ["waiting", "Needs you"], awaiting_human_input: ["waiting", "Needs you"], awaiting_planner_input: ["waiting", "Waiting"], interrupted: ["waiting", "Interrupted"], blocked: ["waiting", "Waiting for another step"],
  needs_review: ["waiting", "Needs a check"], complete: ["done", "Done"], completed: ["done", "Done"], failed: ["failed", "Failed"], cancelled: ["failed", "Stopped"], stopped: ["failed", "Stopped"],
};
export function workState(status: string): { ring: RingState; label: string } {
  const [ring, label] = STATES[status] ?? ["waiting", status.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase())];
  return { ring, label };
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
