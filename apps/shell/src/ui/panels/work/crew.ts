// Who is busy, what is next and what is finished, from the lists the frame already has.

import { t } from "@/lib/i18n/screens/people";
import type { PendingApproval, Project, ProjectStewardReview, ScheduledJob, ThreadSummary } from "@/lib/api";
import type { LiveRunState } from "@/lib/live-run-bus";
import { timeOf } from "./format";

const DONE = new Set(["completed", "complete", "done", "closed", "resolved", "archived"]);
const RECENT_MS = 15 * 60_000;

export const realThreads = (threads: ThreadSummary[]) => threads.filter((thread) => !thread.system_internal);
export const botsOf = (thread: ThreadSummary) => [...new Set([thread.project_id, ...(thread.group_project_ids ?? [])].filter((id): id is string => Boolean(id)))];

export type CrewState = "you" | "working" | "done" | "paused" | "idle";
export interface CrewRow { bot: Project; state: CrewState; doing: string; progress: number; thread: ThreadSummary | undefined; waiting: number }

export function crewRows(bots: Project[], threads: ThreadSummary[], approvals: Array<Pick<PendingApproval, "session_id">>, live: Record<string, LiveRunState>, now = Date.now(), runs: (thread: ThreadSummary) => boolean = () => false): CrewRow[] {
  const latest = new Map<string, ThreadSummary>();
  const waiting = new Map<string, number>(), busy = new Set<string>();
  for (const thread of realThreads(threads)) {
    for (const id of botsOf(thread)) if (!latest.has(id) || latest.get(id)!.updated_at < thread.updated_at) latest.set(id, thread);
    if (runs(thread)) for (const id of botsOf(thread)) busy.add(id);
    const open = thread.session_id && thread.project_id ? approvals.filter((item) => item.session_id === thread.session_id).length : 0;
    if (open) waiting.set(thread.project_id!, (waiting.get(thread.project_id!) ?? 0) + open);
  }
  const order: CrewState[] = ["you", "working", "done", "idle", "paused"];
  const last = (bot: Project) => bot.last_activity_at ?? bot.created_at;
  return bots.filter((bot) => bot.status !== "archived").map((bot): CrewRow => {
    const run = live[bot.id], thread = latest.get(bot.id), open = waiting.get(bot.id) ?? 0, steps = run?.steps ?? [];
    const state: CrewState = bot.bot_paused ? "paused" : open ? "you" : run?.running || busy.has(bot.id) || now - timeOf(bot.last_activity_at) < RECENT_MS ? "working" : thread && DONE.has(thread.status) ? "done" : "idle";
    const doing = state === "you" ? t("people.crew.toDecide", { n: open }) : run?.running && steps.length ? steps[steps.length - 1]! : thread?.title ?? (thread ? t("people.crew.untitled") : t("people.crew.noSessions"));
    return { bot, state, doing, thread, waiting: open, progress: run?.running && steps.length ? steps.length / (steps.length + 1) * 100 : state === "done" ? 100 : 0 };
  }).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || last(b.bot).localeCompare(last(a.bot)));
}

export const upcoming = (jobs: ScheduledJob[], now = Date.now()) => jobs.filter((job) => job.enabled && job.next_run_at !== null && job.next_run_at >= now - 60_000).sort((a, b) => a.next_run_at! - b.next_run_at!);

export interface Lane { botId: string; spans: Array<{ id: string; left: number; width: number; title: string }> }
/** Each bot's sessions today, from 06:00 (or the first one) until now, in percent of that time. */
export function workLanes(threads: ThreadSummary[], known: (id: string) => boolean, now = Date.now()): { from: number; lanes: Lane[] } {
  const day = new Date(now), midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const today = realThreads(threads).filter((thread) => timeOf(thread.updated_at) >= midnight);
  const from = Math.min(midnight + 6 * 3_600_000, now - 3_600_000, ...today.map((thread) => Math.max(midnight, timeOf(thread.created_at))));
  const place = (ms: number) => Math.max(0, Math.min(100, (ms - from) / (now - from) * 100));
  const lanes = new Map<string, Lane>();
  for (const thread of today) for (const botId of botsOf(thread).filter(known)) {
    const left = place(timeOf(thread.created_at)), width = Math.max(2, place(timeOf(thread.updated_at)) - left);
    const lane = lanes.get(botId) ?? { botId, spans: [] };
    lane.spans.push({ id: thread.id, left: Math.min(left, 98), width, title: thread.title ?? t("people.crew.untitled") });
    lanes.set(botId, lane);
  }
  return { from, lanes: [...lanes.values()].sort((a, b) => b.spans.length - a.spans.length) };
}

/** Finished sessions, newest first. Without any, the latest ones that were really used. */
export function finishedThreads(threads: ThreadSummary[], botId?: string): { done: boolean; items: ThreadSummary[] } {
  const mine = realThreads(threads).filter((thread) => !botId || botsOf(thread).includes(botId)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const done = mine.filter((thread) => DONE.has(thread.status));
  return done.length ? { done: true, items: done } : { done: false, items: mine.filter((thread) => thread.session_id) };
}

export interface Idea { id: string; botId?: string; title: string; why: string; ask: string }
/** A check of the bots' work, turned into something to say yes to. */
export function reviewIdea(review: ProjectStewardReview): Idea {
  const name = review.project_name, seen = (kind: string) => review.evidence.find((item) => item.kind === kind);
  const id = `review:${review.review_key}`, botId = review.project_id;
  if (review.recommendation === "inspect_routine") return { id, botId, title: t("people.idea.fix", { name }), why: seen("routine_failures")?.count === undefined ? t("people.idea.failedSeveral") : t("people.idea.failedTimes", { n: seen("routine_failures")!.count! }), ask: `${name}'s scheduled work keeps failing. Find out why, fix what you can, and tell me what you need from me.` };
  if (review.recommendation === "review_blocked_work") return { id, botId, title: t("people.idea.moving", { name }), why: seen("blocked_tasks")?.count === undefined ? t("people.idea.stuckSome") : t("people.idea.stuck", { n: seen("blocked_tasks")!.count! }), ask: `${name} has tasks that are stuck. Tell me what blocks each one and what I should decide.` };
  if (review.recommendation === "inspect_extension_health") return { id, botId, title: t("people.idea.repair", { name }), why: t("people.idea.stopped"), ask: `Something ${name} is connected to stopped working. Check it and tell me how to repair it.` };
  const days = seen("inactivity")?.days;
  return { id, botId, title: t("people.idea.checkIn", { name }), why: days ? t("people.idea.quietDays", { days }) : t("people.idea.quiet"), ask: `${name} has been quiet. Suggest what it could do for us this week, or whether to pause it.` };
}

/** Bots share five colours. In one chart each still needs its own, so a taken colour moves on to a free one. */
export const CHART_COLORS = ["orange", "blue", "green", "purple", "teal"] as const;
export function chartColors(items: Array<{ id: string; color: string }>): Map<string, string> {
  const free = new Set<string>(CHART_COLORS), out = new Map<string, string>();
  for (const item of items) if (free.delete(item.color)) out.set(item.id, item.color);
  for (const item of items) if (!out.has(item.id)) {
    const next = CHART_COLORS.find((color) => free.has(color));
    if (next) free.delete(next);
    out.set(item.id, next ?? "slate");
  }
  return out;
}
