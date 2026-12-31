// D22.W12: the shell path a browser push opens, from its alert kind and stable notification id.
import { alertKindForPush } from "@naelao/types";

export function pushTargetPath(alertKind: unknown, notificationId?: string | null): string {
  const kind = alertKindForPush(alertKind, notificationId ?? null);
  if (kind === "decision") return "/approvals";
  if (kind === "mention") {
    const thread = /^mention:([A-Za-z0-9_-]{1,64}):/.exec(notificationId ?? "")?.[1];
    if (thread) return `/threads/${thread}`;
  }
  return "/notifications";
}
