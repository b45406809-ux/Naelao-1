// Per-user browser-push gate: the user's Activity-page switches and quiet hours decide whether a
// web push is sent. The in-app activity item is recorded elsewhere (SpaceDO) and is never affected.
// Fails open: a preference read failure (or a database without migration 0317) delivers the push,
// which is exactly the behaviour before preferences existed.
import {
  alertKindForPush,
  decidePushDelivery,
  notificationPreferencesFromRow,
  type NotificationAlertKind,
  type NotificationPreferencesRow,
} from "@naelao/types";

export type PushGateResult =
  | { deliver: true; kind: NotificationAlertKind | null }
  | { deliver: false; kind: NotificationAlertKind | null; reason: "push_alert_disabled" | "push_quiet_hours" };

export async function checkPushPreferences(
  db: D1Database,
  input: { spaceId: string; userId: string; alertKind?: unknown; notificationId?: string | null; now?: number },
): Promise<PushGateResult> {
  const kind = alertKindForPush(input.alertKind, input.notificationId ?? null);
  let row: NotificationPreferencesRow | null = null;
  try {
    row = await db.prepare(
      `SELECT alert_decision, alert_failure, alert_sign_in, alert_credits, alert_routine,
              quiet_enabled, quiet_start, quiet_end, timezone, digest_enabled, digest_time, digest_channel
         FROM notification_preferences WHERE space_id = ? AND user_id = ?`,
    ).bind(input.spaceId, input.userId).first<NotificationPreferencesRow>();
  } catch {
    return { deliver: true, kind };
  }
  if (!row) return { deliver: true, kind };
  const decision = decidePushDelivery(notificationPreferencesFromRow(row), kind, input.now ?? Date.now());
  if (decision.deliver) return { deliver: true, kind };
  return { deliver: false, kind, reason: decision.reason === "quiet_hours" ? "push_quiet_hours" : "push_alert_disabled" };
}
