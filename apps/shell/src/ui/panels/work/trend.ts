// Days and weeks for the charts, and the words around them.

import type { SpaceAnalytics } from "@/lib/api";
import type { UsageSummary } from "@/lib/usage-format";
import type { SpacePlanDto } from "@/lib/plan-api";
import { csv, duration, shortDate } from "./format";

const DAY = 86_400_000;
export const SPACE_BOT = "space";
export const botKey = (id: string | null) => id ?? SPACE_BOT;
export const percent = (rate: number | null) => rate === null ? "–" : `${Math.round(rate * 100)}%`;

export interface Bucket { day: string; label: string; runs: number; credits: number; byBot: Map<string, { runs: number; credits: number }> }
/** Days, or weeks from Monday when there are more than 31 of them. */
export function buckets(daily: SpaceAnalytics["daily"]): Bucket[] {
  const weekly = daily.length > 31, out = new Map<string, Bucket>();
  for (const row of [...daily].sort((a, b) => a.day.localeCompare(b.day))) {
    const at = Date.parse(`${row.day}T00:00:00Z`);
    if (Number.isNaN(at)) continue;
    const start = weekly ? at - (new Date(at).getUTCDay() + 6) % 7 * DAY : at, day = new Date(start).toISOString().slice(0, 10);
    const bucket = out.get(day) ?? { day, label: weekly ? shortDate(start, true) : String(new Date(start).getUTCDate()), runs: 0, credits: 0, byBot: new Map() };
    bucket.runs += row.runs; bucket.credits += row.credits;
    for (const part of row.by_bot) { const key = botKey(part.bot_id), sum = bucket.byBot.get(key) ?? { runs: 0, credits: 0 }; bucket.byBot.set(key, { runs: sum.runs + part.runs, credits: sum.credits + part.credits }); }
    out.set(day, bucket);
  }
  return [...out.values()];
}

/** The last days up to today, in UTC like the record itself, with empty days kept. */
export const lastDays = (byDay: Record<string, number>, days: number, now = Date.now()) => Array.from({ length: days }, (_, index) => {
  const day = new Date(now - (days - 1 - index) * DAY).toISOString().slice(0, 10);
  return { day, credits: byDay[day] ?? 0 };
});

/** When the credits of this month run out at the speed they went so far. Null when nobody can tell. */
export function runsOut(used: number, plan: Pick<SpacePlanDto, "included_credits" | "cycle_start" | "cycle_end"> | null | undefined, now = Date.now()): { at: number; end: number; early: boolean } | null {
  if (!plan || plan.included_credits <= 0 || used <= 0) return null;
  const start = Date.parse(plan.cycle_start), end = Date.parse(plan.cycle_end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || now <= start) return null;
  const at = start + plan.included_credits / (used / Math.max(1, (now - start) / DAY)) * DAY;
  return { at, end, early: at < end };
}
export const cycleUsage = (summary: UsageSummary, plan: Pick<SpacePlanDto, "cycle_start"> | null | undefined) => {
  const cycle = summary.window_usage.windows.find((item) => item.window === "cycle");
  return plan && cycle?.status !== "unavailable" && cycle?.used_micros != null ? cycle.used_micros / 10_000 : summary.totals.cost_credits;
};

export function analyticsCsv(data: SpaceAnalytics, nameOf: (id: string | null, name: string) => string): string {
  const { runs, autonomy, credits, decisions, safety, reliability } = data;
  return csv([
    ["Last days", data.window_days], [],
    ["Summary", "Value"], ["Runs", runs.total], ["Finished", runs.completed], ["Failed", runs.failed], ["Finished without asking", autonomy.completed_without_approval], ["Times asked", autonomy.approval_requests], ["Credits used", credits.used],
    ...(decisions ? [["Approved", decisions.approved], ["Skipped", decisions.declined], ["Expired", decisions.expired], ["Usual time to answer", duration(decisions.median_answer_ms)]] : []),
    ["Recovered runs", safety.runs_recovered], ["Failed for good", safety.runs_failed_for_good], ["Paused by you", safety.paused_by_you], ["Stopped by a rule", safety.actions_blocked], ["Average time to finish", duration(reliability.avg_completion_duration_ms)], ["Tokens", data.tokens_used], [],
    ["Day", "Runs", "Credits"], ...[...data.daily].sort((a, b) => a.day.localeCompare(b.day)).map((row) => [row.day, row.runs, row.credits]), [],
    ["Bot", "Runs", "Finished", "Failed", "Credits", "Went well"], ...data.bots.map((bot) => [nameOf(bot.bot_id, bot.name), bot.runs, bot.completed, bot.failed, bot.credits, percent(bot.success_rate)]),
  ]);
}
