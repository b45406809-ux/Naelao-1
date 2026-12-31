// Days and weeks for the charts, and the words around them.

import { t } from "@/lib/i18n/screens/people";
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
    [t("people.csv.lastDays"), data.window_days], [],
    [t("people.csv.summary"), t("people.csv.value")], [t("people.csv.runs"), runs.total], [t("people.csv.finished"), runs.completed], [t("people.csv.failed"), runs.failed], [t("people.csv.withoutAsking"), autonomy.completed_without_approval], [t("people.csv.timesAsked"), autonomy.approval_requests], [t("people.csv.credits"), credits.used],
    ...(decisions ? [[t("people.csv.approved"), decisions.approved], [t("people.csv.skipped"), decisions.declined], [t("people.csv.expired"), decisions.expired], [t("people.csv.answerTime"), duration(decisions.median_answer_ms)]] : []),
    [t("people.csv.recovered"), safety.runs_recovered], [t("people.csv.failedGood"), safety.runs_failed_for_good], [t("people.csv.paused"), safety.paused_by_you], [t("people.csv.stopped"), safety.actions_blocked], [t("people.csv.average"), duration(reliability.avg_completion_duration_ms)], [t("people.csv.tokens"), data.tokens_used], [],
    [t("people.csv.day"), t("people.csv.runs"), t("people.csv.colCredits")], ...[...data.daily].sort((a, b) => a.day.localeCompare(b.day)).map((row) => [row.day, row.runs, row.credits]), [],
    [t("people.csv.bot"), t("people.csv.runs"), t("people.csv.finished"), t("people.csv.failed"), t("people.csv.colCredits"), t("people.csv.wentWell")], ...data.bots.map((bot) => [nameOf(bot.bot_id, bot.name), bot.runs, bot.completed, bot.failed, bot.credits, percent(bot.success_rate)]),
  ]);
}
