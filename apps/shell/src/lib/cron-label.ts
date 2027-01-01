/** Plain-language label for the 5-field cron schedules Naelao creates (Workflows, Discover). */
import { t as st } from "@/lib/i18n/screens/words";
import { dateLocale } from "@/lib/i18n/translator";

// 1 January 2023 was a Sunday.
const weekday = (day: number) => new Date(Date.UTC(2023, 0, 1 + day)).toLocaleDateString(dateLocale(), { weekday: "long", timeZone: "UTC" });

export function describeCron(expr: string): string {
  const other = () => st("words.cron.other", { expression: expr });
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return other();
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && hour === "*" && dom === "*" && mon === "*" && dow === "*") return st("words.cron.minutes", { minutes: everyMin[1]! });
  if (/^\d+$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") return st("words.cron.hourly");
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || mon !== "*") return other();
  const at = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (dom === "*" && dow === "*") return st("words.cron.daily", { time: at });
  if (dom === "*" && dow === "1-5") return st("words.cron.weekday", { time: at });
  if (dom === "*" && /^\d$/.test(dow)) return st("words.cron.weekly", { day: weekday(Number(dow) % 7), time: at });
  if (/^\d+$/.test(dom) && dow === "*") return st("words.cron.monthly", { day: dom, time: at });
  return other();
}
