// When planned work runs, and how it went, in words. No React here.

import type { ScheduledJob, ScheduledJobRevision, ScheduledJobRun } from "@/lib/api";

export type Rhythm = "day" | "weekdays" | "week" | "hour" | "custom";
export interface When { rhythm: Rhythm; time: string; weekday: number; cron: string }
export const RHYTHMS: ReadonlyArray<{ value: Rhythm; label: string }> = [{ value: "day", label: "Every day" }, { value: "weekdays", label: "Weekdays" }, { value: "week", label: "Weekly" }, { value: "hour", label: "Hourly" }];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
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
    case "hour": return "every hour";
    case "day": return `every day at ${when.time}`;
    case "weekdays": return `weekdays at ${when.time}`;
    case "week": return `${WEEKDAYS[when.weekday]}s at ${when.time}`;
    case "custom": {
      const every = /^\*\/(\d+) \* \* \* \*$/.exec(cron.trim());
      if (every) return `every ${every[1]} minutes`;
      const month = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(cron.trim());
      return month ? `day ${month[3]} of each month at ${two(month[2]!)}:${two(month[1]!)}` : "at its own times";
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
  if (run.outcome_status === "outcome_unknown") return { text: "Needs a check", color: "var(--t-orange)" };
  if (run.outcome_status === "failed") return { text: "Failed", color: "var(--ring-fail)" };
  if (run.outcome_status === "skipped") return { text: "Skipped" };
  return { text: run.outcome_status === "reconciled_no_effect" ? "Nothing changed" : "Done", color: "var(--t-green)" };
}
const readable = (error: string) => /^[a-z0-9]+(_[a-z0-9]+)+$/i.test(error) ? "It stopped before it was done" : error;
export function runLine(run: ScheduledJobRun): string {
  const seconds = run.duration_ms == null ? null : Math.max(1, Math.round(run.duration_ms / 1000));
  return [
    run.outcome_status === "skipped" ? run.skipped_busy ? "The bot was busy" : "Not needed" : run.error ? readable(run.error) : "",
    run.resolution_note ? `Checked: ${run.resolution_note}` : "",
    run.requested_by_user_id ? "Started by hand" : "",
    seconds === null ? "" : seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`,
    run.cost_credits == null ? "" : `${run.cost_credits} credits`,
  ].filter(Boolean).join(", ");
}

/** The state worth a word beside a schedule's name, or nothing when all is well. */
export function jobTrouble(job: ScheduledJob, late: boolean): string {
  if (job.pending_change) return "Asks for a change";
  if (!job.enabled) return "";
  if (job.consecutive_failures > 0) return job.consecutive_failures === 1 ? "Failed last time" : `Failed ${job.consecutive_failures} times in a row`;
  return late ? "Late" : "";
}

const WHO: Record<string, string> = { bot: "The bot, asked in a chat", owner: "The bot's owner", space_admin: "A Space admin", template: "A template", system: "Naelao" };
const STATE: Record<string, string> = { active: "in use now", pending_confirmation: "waiting for an OK", superseded: "replaced", rejected: "turned down" };
/** Newest first, each saying what differs from the one before it. */
export function jobChanges(revisions: ScheduledJobRevision[]): Array<{ id: string; title: string; text: string; chatId: string | null; at: string | number }> {
  return revisions.map((now, index) => {
    const before = revisions[index + 1], changes: string[] = [];
    if (!before) changes.push(now.cron_expression ? `Made to run ${whenWords(now.cron_expression)}` : "Made");
    else {
      if (now.cron_expression !== before.cron_expression) changes.push(`Runs ${whenWords(now.cron_expression ?? "")}, was ${whenWords(before.cron_expression ?? "")}`);
      if ((now.tz ?? "UTC") !== (before.tz ?? "UTC")) changes.push(`Time zone is ${now.tz ?? "UTC"}, was ${before.tz ?? "UTC"}`);
      if ((now.instruction_text ?? "") !== (before.instruction_text ?? "")) changes.push(`Does “${now.instruction_text ?? ""}”, was “${before.instruction_text ?? ""}”`);
      if (changes.length === 0) changes.push("Limits or permissions changed");
    }
    return { id: now.id, title: `${WHO[now.author_kind] ?? "Someone"}, ${STATE[now.state] ?? now.state.replaceAll("_", " ")}`, text: changes.join(". "), chatId: now.source_chat_id, at: now.created_at };
  });
}

/** What the person typed under "Limits", checked before it is sent. */
export function parseLimits(input: { actions: string; credits: string; people: string; anyone: boolean; perRun: string; perDay: string }) {
  const list = (text: string) => text.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
  const whole = (text: string, what: string) => { const value = Number(text); if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) throw new Error(`${what} must be a whole number.`); return value; };
  const actions = list(input.actions), credits = whole(input.credits || "0", "The credit limit"), people = list(input.people);
  if (actions.length > 64 || new Set(actions).size !== actions.length || actions.some((name) => !/^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(name))) throw new Error("Write each action's name once, with commas between them.");
  if (actions.length > 0 && credits === 0) throw new Error("Set a credit limit for each run before you let it act without asking.");
  const outbound = {
    ...(people.length ? { recipients: people } : input.anyone ? { recipients: [] } : {}),
    ...(input.perRun.trim() ? { max_messages_per_run: whole(input.perRun, "Messages per run") } : {}),
    ...(input.perDay.trim() ? { max_messages_per_day: whole(input.perDay, "Messages per day") } : {}),
  };
  return { approved_actions: actions, max_run_credits: credits, ...(Object.keys(outbound).length ? { outbound } : {}) };
}
