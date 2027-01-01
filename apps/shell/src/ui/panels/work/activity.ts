// What kind of news an item is. The server only names the event.

import type { AppNotification } from "@/lib/api";

export type News = "needs" | "done" | "problem" | "info";
export function newsOf(item: Pick<AppNotification, "kind" | "severity">): News {
  if (item.kind === "approval_requested") return "needs";
  if (item.severity === "critical" || /fail|error|expired|revoked/i.test(item.kind)) return "problem";
  if (item.severity === "warning") return "needs";
  return /complet|finish|done|succeed|passed|ready/i.test(item.kind) ? "done" : "info";
}
/**
 * Where a notice leads. `related_id` is a different thing for every kind (an approval, an incident, a channel
 * conversation, an alert's own key), so it is never read as the address of a chat.
 */
export function newsPath(item: Pick<AppNotification, "kind" | "project_id">, spaceBotId?: string): string | null {
  if (item.kind === "approval_requested") return "approvals";
  if (item.kind === "status_incident") return STATUS_PAGE;
  if (item.kind === "usage_alert") return "usage";
  if (item.kind === "inbound_message_blocked" || item.kind.startsWith("channel_extension_")) return "inbox";
  if (item.kind === "extension_publisher_revoked") return "discover";
  return item.project_id ? item.project_id === spaceBotId ? "tickets" : `bots/${encodeURIComponent(item.project_id)}` : null;
}
/** Outside the app's own pages, so it opens beside them, like the banner's Details link. */
export const STATUS_PAGE = "/status";
