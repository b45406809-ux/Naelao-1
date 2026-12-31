import { t as st } from "@/lib/i18n/screens/people";
import { dateLocale, t, timeAgo } from "@/lib/i18n/translator";
// Times and counts as people say them.

/** The database writes some times without a zone; they are always UTC. */
export function timeOf(value: string | number | null | undefined): number {
  if (typeof value === "number") return value;
  if (!value) return Number.NaN;
  const zoned = /(Z|[+-]\d\d:?\d\d)$/.test(value);
  return Date.parse(zoned ? value : `${value.replace(" ", "T")}${value.includes(":") ? "Z" : ""}`);
}

export const cap = (text: string) => text ? text[0]!.toUpperCase() + text.slice(1) : text;
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString(dateLocale())} ${n === 1 ? one : many}`;
export const names = (list: string[]) => list.length < 2 ? list[0] ?? "" : st("people.list.and", { first: list.slice(0, -1).join(st("people.list.sep")), last: list[list.length - 1]! });

export function ago(value: string | number | null | undefined, now = Date.now()): string {
  const then = timeOf(value);
  if (Number.isNaN(then)) return "";
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return t("time.now");
  const english = dateLocale().startsWith("en");
  if (!english && minutes < 43_200) return minutes < 60 ? timeAgo(minutes, "minute") : minutes < 1440 ? timeAgo(Math.floor(minutes / 60), "hour") : timeAgo(Math.floor(minutes / 1440), "day");
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 43_200) return count(Math.floor(minutes / 1440), "day") + " ago";
  return shortDate(then);
}

export function timeLeft(expiresAt: number, now = Date.now()): string {
  const minutes = Math.floor((expiresAt - now) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (expiresAt <= now) return st("people.fmt.expired");
  if (minutes < 60) return st("people.fmt.minLeft", { n: Math.max(1, minutes) });
  if (minutes < 2880) return st("people.fmt.hLeft", { n: Math.floor(minutes / 60) });
  return st("people.fmt.daysLeft", { n: Math.floor(minutes / 1440) });
}

export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return st("people.fmt.unknown");
  if (ms < 60_000) return st("people.fmt.seconds", { n: Math.max(1, Math.round(ms / 1000)) });
  if (ms < 3_600_000) return st("people.fmt.minutes", { n: Math.round(ms / 60_000) });
  return st("people.fmt.hours", { n: (ms / 3_600_000).toFixed(1) });
}

export const clock = (value: string | number) => new Date(timeOf(value)).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });
export const shortDate = (value: string | number, utc = false) => new Date(timeOf(value)).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", ...(utc ? { timeZone: "UTC" } : {}) });
const dayStart = (ms: number) => { const day = new Date(ms); return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime(); };

export function dayOf(value: string | number, now = Date.now()): "Today" | "Yesterday" | "Earlier" {
  const then = timeOf(value), today = dayStart(now);
  return then >= today ? "Today" : then >= dayStart(today - 3_600_000) ? "Yesterday" : "Earlier";
}

/** A time today reads as a clock, tomorrow says so, later is a weekday. */
export function whenNext(ms: number, now = Date.now()): string {
  const tomorrow = dayStart(dayStart(now) + 30 * 3_600_000), after = dayStart(tomorrow + 30 * 3_600_000);
  if (ms < tomorrow) return clock(ms);
  if (ms < after) return st("people.fmt.tomorrow", { time: clock(ms) });
  return new Date(ms).toLocaleDateString(dateLocale(), { weekday: "short", day: "numeric", month: "short" });
}

/** Cells that a spreadsheet would run as a formula are quoted. */
export function csv(rows: Array<Array<string | number>>): string {
  return rows.map((row) => row.map((cell) => {
    const text = typeof cell === "string" && /^\s*[=+@-]/.test(cell) ? `'${cell}` : String(cell);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(",")).join("\r\n") + "\r\n";
}
