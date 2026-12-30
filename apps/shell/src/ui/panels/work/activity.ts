// What kind of news an item is. The server only names the event.

import type { AppNotification } from "@/lib/api";

export type News = "needs" | "done" | "problem" | "info";
export function newsOf(item: Pick<AppNotification, "kind" | "severity">): News {
  if (item.kind === "approval_requested") return "needs";
  if (item.severity === "critical" || /fail|error|expired|revoked/i.test(item.kind)) return "problem";
  if (item.severity === "warning") return "needs";
  return /complet|finish|done|succeed|passed|ready/i.test(item.kind) ? "done" : "info";
}
export const newsPath = (item: Pick<AppNotification, "kind" | "related_id" | "project_id">, spaceBotId?: string): string | null =>
  item.kind === "approval_requested" ? "approvals" : item.related_id ? `sessions/${encodeURIComponent(item.related_id)}` : item.project_id ? item.project_id === spaceBotId ? "tickets" : `bots/${encodeURIComponent(item.project_id)}` : null;
