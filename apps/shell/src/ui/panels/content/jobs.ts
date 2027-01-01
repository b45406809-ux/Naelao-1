// When planned work runs, and how it went, in words. No React here.

import type { ScheduledJob, ScheduledJobRevision, ScheduledJobRun } from "@/lib/api";
import { t } from "@/lib/i18n/screens/content";

export type Rhythm = "day" | "weekdays" | "week" | "hour" | "custom";
export interface When { rhythm: Rhythm; time: string; weekday: number; cron: string }
export const rhythms = (): ReadonlyArray<{ value: Rhythm; label: string }> => [{ value: "day", label: t("content.jobs.everyDay") }, { value: "weekdays", label: t("content.jobs.weekdays") }, { value: "week", label: t("content.jobs.weekly") }, { value: "hour", label: t("content.jobs.hourly") }];
const DAYS = ["content.jobs.day0", "content.jobs.day1", "content.jobs.day2", "content.jobs.day3", "content.jobs.day4", "content.jobs.day5", "content.jobs.day6"] as const;
const ON_DAY = ["content.jobs.on0", "content.jobs.on1", "content.jobs.on2", "content.jobs.on3", "content.jobs.on4", "content.jobs.on5", "content.jobs.on6"] as const;
export const weekdays = (): string[] => DAYS.map((key) => t(key));
export const DEFAULT_WHEN: When = { rhythm: "day", time: "09:00", weekday: 1, cron: "" };

const two = (value: string | number) => String(value).padStart(2, "0");
export function cronOf(when: When): string {
  const [hour = 9, minute = 0] = when.time.split(":").map(Number);
  switch (when.rhythm) {
    case "hour": return `${minute} * * * *`;
    case "day": return `${minute} ${hour} * * *`;
    case "weekdays": return `${minute} ${hour} * * 1-5`;
    case "week": return `${minute} ${hour} * * ${when.weekday}`;
    case "custom": return when.cron.trim();
  }
}
export function whenOf(cron: string): When {
  const base: When = { ...DEFAULT_WHEN, cron };
  const match = /^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-7])$/.exec(cron.trim().replace(/\s+/g, " "));
  if (!match) return { ...base, rhythm: "custom" };
  const [, minute = "0", hour = "*", day = "*"] = match;
  if (hour === "*") return day === "*" ? { ...base, rhythm: "hour", time: `09:${two(minute)}` } : { ...base, rhythm: "custom" };
  const time = `${two(hour)}:${two(minute)}`;
  return day === "*" ? { ...base, rhythm: "day", time } : day === "1-5" ? { ...base, rhythm: "weekdays", time } : { ...base, rhythm: "week", time, weekday: Number(day) % 7 };
}
/** Fits after a name: "weekdays at 07:00". */
export function whenWords(cron: string): string {
  const when = whenOf(cron);
  switch (when.rhythm) {
    case "hour": return t("content.jobs.everyHour");
    case "day": return t("content.jobs.everyDayAt", { time: when.time });
    case "weekdays": return t("content.jobs.weekdaysAt", { time: when.time });
    case "week": return t(ON_DAY[when.weekday]!, { time: when.time });
    case "custom": {
      const every = /^\*\/(\d+) \* \* \* \*$/.exec(cron.trim());
      if (every) return t("content.jobs.everyMinutes", { count: every[1]! });
      const month = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(cron.trim());
      return month ? t("content.jobs.monthly", { day: month[3]!, time: `${two(month[2]!)}:${two(month[1]!)}` }) : t("content.jobs.ownTimesWords");
    }
  }
}

export function nameFrom(sentence: string): string {
  const clean = sentence.trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  const short = clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

export const runGood = (run: ScheduledJobRun) => ["completed", "reconciled_completed", "reconciled_no_effect"].includes(run.outcome_status);
export const runBad = (run: ScheduledJobRun) => run.outcome_status === "failed" || run.outcome_status === "outcome_unknown";
export function runWord(run: ScheduledJobRun): { text: string; color?: string } {
  if (run.outcome_status === "outcome_unknown") return { text: t("content.jobs.needsCheck"), color: "var(--t-orange)" };
  if (run.outcome_status === "failed") return { text: t("content.jobs.failed"), color: "var(--ring-fail)" };
  if (run.outcome_status === "waiting") return { text: t("content.jobs.needsCheck"), color: "var(--t-orange)" };
  if (run.outcome_status === "skipped") return { text: t("content.jobs.skipped") };
  return { text: t(run.outcome_status === "reconciled_no_effect" ? "content.jobs.noChange" : "content.done"), color: "var(--t-green)" };
}
const readable = (error: string) => /^[a-z0-9]+(_[a-z0-9]+)+$/i.test(error) ? t("content.jobs.stoppedEarly") : error;
export function runLine(run: ScheduledJobRun): string {
  const seconds = run.duration_ms == null ? null : Math.max(1, Math.round(run.duration_ms / 1000));
  return [
    run.outcome_status === "skipped" ? t(run.skipped_busy ? "content.jobs.busy" : "content.jobs.notNeeded") : run.error ? readable(run.error) : "",
    run.resolution_note ? t("content.jobs.checked", { note: run.resolution_note }) : "",
    run.requested_by_user_id ? t("content.jobs.byHand") : "",
    seconds === null ? "" : seconds < 90 ? t("content.jobs.seconds", { count: seconds }) : t("content.jobs.minutes", { count: Math.round(seconds / 60) }),
    run.cost_credits == null ? "" : t("content.jobs.credits", { count: run.cost_credits }),
  ].filter(Boolean).join(", ");
}

/** The state worth a word beside a schedule's name, or nothing when all is well. */
export function jobTrouble(job: ScheduledJob, late: boolean): string {
  if (job.pending_change) return t("content.jobs.asksChange");
  if (!job.enabled) return "";
  if (job.consecutive_failures > 0) return job.consecutive_failures === 1 ? t("content.jobs.failedLast") : t("content.jobs.failedRow", { count: job.consecutive_failures });
  return late ? t("content.jobs.late") : "";
}

const WHO = { bot: "content.who.bot", owner: "content.who.owner", space_admin: "content.who.admin", template: "content.who.template" } as const;
const STATE = { active: "content.rev.active", pending_confirmation: "content.rev.pending", superseded: "content.rev.superseded", rejected: "content.rev.rejected" } as const;
const who = (kind: string) => { const key = (WHO as Record<string, (typeof WHO)[keyof typeof WHO] | undefined>)[kind]; return key ? t(key) : kind === "system" ? "Naelao" : t("content.who.someone"); };
const stateWord = (state: string) => { const key = (STATE as Record<string, (typeof STATE)[keyof typeof STATE] | undefined>)[state]; return key ? t(key) : state.replaceAll("_", " "); };
/** Newest first, each saying what differs from the one before it. */
export function jobChanges(revisions: ScheduledJobRevision[]): Array<{ id: string; title: string; text: string; chatId: string | null; at: string | number }> {
  return revisions.map((now, index) => {
    const before = revisions[index + 1], changes: string[] = [];
    if (!before) changes.push(now.cron_expression ? t("content.rev.madeToRun", { when: whenWords(now.cron_expression) }) : t("content.rev.made"));
    else {
      if (now.cron_expression !== before.cron_expression) changes.push(t("content.rev.runs", { now: whenWords(now.cron_expression ?? ""), before: whenWords(before.cron_expression ?? "") }));
      if ((now.tz ?? "UTC") !== (before.tz ?? "UTC")) changes.push(t("content.rev.zone", { now: now.tz ?? "UTC", before: before.tz ?? "UTC" }));
      if ((now.instruction_text ?? "") !== (before.instruction_text ?? "")) changes.push(t("content.rev.does", { now: now.instruction_text ?? "", before: before.instruction_text ?? "" }));
      if (changes.length === 0) changes.push(t("content.rev.limits"));
    }
    return { id: now.id, title: `${who(now.author_kind)}, ${stateWord(now.state)}`, text: changes.join(". "), chatId: now.source_chat_id, at: now.created_at };
  });
}

/** What the person typed under "Limits", checked before it is sent. */
export function parseLimits(input: { actions: string; credits: string; people: string; anyone: boolean; perRun: string; perDay: string }) {
  const list = (text: string) => text.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
  const whole = (text: string, problem: "content.limits.credits" | "content.limits.perRun" | "content.limits.perDay") => { const value = Number(text); if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) throw new Error(t(problem)); return value; };
  const actions = list(input.actions), credits = whole(input.credits || "0", "content.limits.credits"), people = list(input.people);
  if (actions.length > 64 || new Set(actions).size !== actions.length || actions.some((name) => !/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(name))) throw new Error(t("content.limits.names"));
  if (actions.length > 0 && credits === 0) throw new Error(t("content.limits.needCredit"));
  const outbound = {
    ...(people.length ? { recipients: people } : input.anyone ? { recipients: [] } : {}),
    ...(input.perRun.trim() ? { max_messages_per_run: whole(input.perRun, "content.limits.perRun") } : {}),
    ...(input.perDay.trim() ? { max_messages_per_day: whole(input.perDay, "content.limits.perDay") } : {}),
  };
  return { approved_actions: actions, max_run_credits: credits, ...(Object.keys(outbound).length ? { outbound } : {}) };
}
