/** Plain-language label for the 5-field cron schedules Naelao creates (Workflows, Discover). */
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function describeCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return `Schedule ${expr}`;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && hour === "*" && dom === "*" && mon === "*" && dow === "*") return `Every ${everyMin[1]} minutes`;
  if (/^\d+$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") return "Every hour";
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || mon !== "*") return `Schedule ${expr}`;
  const at = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (dom === "*" && dow === "*") return `Every day ${at}`;
  if (dom === "*" && dow === "1-5") return `Every weekday ${at}`;
  if (dom === "*" && /^\d$/.test(dow)) return `Every ${DAYS[Number(dow) % 7]} ${at}`;
  if (/^\d+$/.test(dom) && dow === "*") return `Day ${dom} of each month ${at}`;
  return `Schedule ${expr}`;
}
