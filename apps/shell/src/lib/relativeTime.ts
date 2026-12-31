/** Short, human "when" for list rows. Deliberately coarse — a session list needs "2h ago", not a
 *  timestamp precise enough to read as data. */
import { dateLocale, t, timeAgo } from "./i18n/translator";

export function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const mins = Math.floor((Date.now() - then) / 60_000);
  if (mins < 1) return t("time.now");
  if (mins < 60) return timeAgo(mins, "minute", "narrow");
  const hours = Math.floor(mins / 60);
  if (hours < 24) return timeAgo(hours, "hour", "narrow");
  const days = Math.floor(hours / 24);
  if (days < 30) return timeAgo(days, "day", "narrow");
  return new Date(iso).toLocaleDateString(dateLocale());
}
