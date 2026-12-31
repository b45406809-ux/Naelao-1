// Per-user notification preferences for one Space (Activity page "Tell me right away when", quiet
// hours and the daily digest). Stored in D1 `notification_preferences` (migration 0317), one row per
// (space_id, user_id). A missing row means DEFAULT_NOTIFICATION_PREFERENCES, which reproduces the
// behaviour before preferences existed: every browser push is delivered, no quiet hours, no digest.
//
// Preferences only gate push delivery. The in-app activity item is always recorded.

export const NOTIFICATION_ALERT_KINDS = ["decision", "mention", "failure", "sign_in", "credits", "routine"] as const;
export type NotificationAlertKind = (typeof NOTIFICATION_ALERT_KINDS)[number];

/** Kinds still pushed during quiet hours: payment (credits) and failures. */
export const QUIET_HOURS_PASS_KINDS: ReadonlySet<NotificationAlertKind> = new Set(["failure", "credits"]);

/** "email" sends the digest to the member's verified address as well as recording it in Activity. */
export const DIGEST_CHANNELS = ["in_app", "email"] as const;
export type DigestChannel = (typeof DIGEST_CHANNELS)[number];

export interface NotificationPreferences {
  alerts: Record<NotificationAlertKind, boolean>;
  quiet_hours: { enabled: boolean; start: string; end: string };
  digest: { enabled: boolean; time: string; channel: DigestChannel };
  /** IANA zone used for quiet hours and the digest's local time. */
  timezone: string;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = Object.freeze({
  alerts: Object.freeze({ decision: true, mention: true, failure: true, sign_in: true, credits: true, routine: true }),
  quiet_hours: Object.freeze({ enabled: false, start: "22:00", end: "07:00" }),
  digest: Object.freeze({ enabled: false, time: "08:00", channel: "in_app" as const }),
  timezone: "UTC",
}) as NotificationPreferences;

export function defaultNotificationPreferences(): NotificationPreferences {
  const d = DEFAULT_NOTIFICATION_PREFERENCES;
  return { alerts: { ...d.alerts }, quiet_hours: { ...d.quiet_hours }, digest: { ...d.digest }, timezone: d.timezone };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidTimeZone(zone: string): boolean {
  if (typeof zone !== "string" || !zone || zone.length > 80) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

export type NotificationPreferencesValidation =
  | { ok: true; value: NotificationPreferences }
  | { ok: false; error: string };

/** Validates a full or partial update and merges it over `base` (defaults when omitted). Unknown
 *  keys are rejected so a typo never silently does nothing. */
export function validateNotificationPreferences(input: unknown, base: NotificationPreferences = defaultNotificationPreferences()): NotificationPreferencesValidation {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "preferences_object_required" };
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!["alerts", "quiet_hours", "digest", "timezone"].includes(key)) return { ok: false, error: `unknown_field:${key}` };
  }
  const next: NotificationPreferences = {
    alerts: { ...base.alerts }, quiet_hours: { ...base.quiet_hours }, digest: { ...base.digest }, timezone: base.timezone,
  };
  if (raw.alerts !== undefined) {
    if (!raw.alerts || typeof raw.alerts !== "object" || Array.isArray(raw.alerts)) return { ok: false, error: "alerts_invalid" };
    for (const [kind, value] of Object.entries(raw.alerts as Record<string, unknown>)) {
      if (!(NOTIFICATION_ALERT_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `unknown_alert:${kind}` };
      if (typeof value !== "boolean") return { ok: false, error: `alert_not_boolean:${kind}` };
      next.alerts[kind as NotificationAlertKind] = value;
    }
  }
  if (raw.quiet_hours !== undefined) {
    const q = raw.quiet_hours as Record<string, unknown>;
    if (!q || typeof q !== "object" || Array.isArray(q)) return { ok: false, error: "quiet_hours_invalid" };
    for (const key of Object.keys(q)) if (!["enabled", "start", "end"].includes(key)) return { ok: false, error: `unknown_field:quiet_hours.${key}` };
    if (q.enabled !== undefined) {
      if (typeof q.enabled !== "boolean") return { ok: false, error: "quiet_hours_enabled_invalid" };
      next.quiet_hours.enabled = q.enabled;
    }
    for (const key of ["start", "end"] as const) {
      if (q[key] === undefined) continue;
      if (typeof q[key] !== "string" || !HHMM.test(q[key] as string)) return { ok: false, error: `quiet_hours_${key}_invalid` };
      next.quiet_hours[key] = q[key] as string;
    }
    if (next.quiet_hours.enabled && next.quiet_hours.start === next.quiet_hours.end) return { ok: false, error: "quiet_hours_empty_window" };
  }
  if (raw.digest !== undefined) {
    const d = raw.digest as Record<string, unknown>;
    if (!d || typeof d !== "object" || Array.isArray(d)) return { ok: false, error: "digest_invalid" };
    for (const key of Object.keys(d)) if (!["enabled", "time", "channel"].includes(key)) return { ok: false, error: `unknown_field:digest.${key}` };
    if (d.enabled !== undefined) {
      if (typeof d.enabled !== "boolean") return { ok: false, error: "digest_enabled_invalid" };
      next.digest.enabled = d.enabled;
    }
    if (d.time !== undefined) {
      if (typeof d.time !== "string" || !HHMM.test(d.time)) return { ok: false, error: "digest_time_invalid" };
      next.digest.time = d.time;
    }
    if (d.channel !== undefined) {
      if (!(DIGEST_CHANNELS as readonly unknown[]).includes(d.channel)) return { ok: false, error: "digest_channel_unavailable" };
      next.digest.channel = d.channel as DigestChannel;
    }
  }
  if (raw.timezone !== undefined) {
    if (typeof raw.timezone !== "string" || !isValidTimeZone(raw.timezone)) return { ok: false, error: "timezone_invalid" };
    next.timezone = raw.timezone;
  }
  return { ok: true, value: next };
}

/** D1 row shape of `notification_preferences`. */
export interface NotificationPreferencesRow {
  alert_decision: number;
  /** Migration 0372; absent on a row read before it, which means on. */
  alert_mention?: number;
  alert_failure: number;
  alert_sign_in: number;
  alert_credits: number;
  alert_routine: number;
  quiet_enabled: number;
  quiet_start: string;
  quiet_end: string;
  timezone: string;
  digest_enabled: number;
  digest_time: string;
  digest_channel: string;
}

export function notificationPreferencesFromRow(row: NotificationPreferencesRow | null | undefined): NotificationPreferences {
  if (!row) return defaultNotificationPreferences();
  const d = DEFAULT_NOTIFICATION_PREFERENCES;
  const time = (value: string, fallback: string) => (typeof value === "string" && HHMM.test(value) ? value : fallback);
  return {
    alerts: {
      decision: row.alert_decision !== 0,
      mention: row.alert_mention !== 0,
      failure: row.alert_failure !== 0,
      sign_in: row.alert_sign_in !== 0,
      credits: row.alert_credits !== 0,
      routine: row.alert_routine !== 0,
    },
    quiet_hours: { enabled: row.quiet_enabled === 1, start: time(row.quiet_start, d.quiet_hours.start), end: time(row.quiet_end, d.quiet_hours.end) },
    digest: { enabled: row.digest_enabled === 1, time: time(row.digest_time, d.digest.time), channel: "in_app" },
    timezone: isValidTimeZone(row.timezone) ? row.timezone : d.timezone,
  };
}

/** Local wall-clock date (YYYY-MM-DD) and minute of day for `now` in `timeZone`. */
export function localClock(timeZone: string, now: number): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: isValidTimeZone(timeZone) ? timeZone : "UTC",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

/** Pure: is `now` inside the user's quiet window? Start inclusive, end exclusive; a window whose
 *  start is after its end wraps past midnight (22:00–07:00). Disabled or empty windows are never quiet. */
export function isInQuietHours(prefs: Pick<NotificationPreferences, "quiet_hours" | "timezone">, now: number): boolean {
  const q = prefs.quiet_hours;
  if (!q.enabled || !HHMM.test(q.start) || !HHMM.test(q.end) || !Number.isFinite(now)) return false;
  const from = minutesOf(q.start), to = minutesOf(q.end);
  if (from === to) return false;
  const local = localClock(prefs.timezone, now).minutes;
  return from < to ? local >= from && local < to : local >= from || local < to;
}

export type PushDecision = { deliver: true } | { deliver: false; reason: "alert_disabled" | "quiet_hours" };

/** Whether a browser push of `kind` (null = unclassified) may be sent now. Unclassified pushes are
 *  not covered by a switch (they were always sent) but do respect quiet hours. */
export function decidePushDelivery(prefs: NotificationPreferences, kind: NotificationAlertKind | null, now: number): PushDecision {
  if (kind && !prefs.alerts[kind]) return { deliver: false, reason: "alert_disabled" };
  if (isInQuietHours(prefs, now) && !(kind && QUIET_HOURS_PASS_KINDS.has(kind))) return { deliver: false, reason: "quiet_hours" };
  return { deliver: true };
}

/** Map an activity (in-app notification) kind and severity to the alert switch that covers it. */
export function alertKindForActivity(kind: string, severity?: string | null): NotificationAlertKind | null {
  const k = (kind || "").toLowerCase();
  if (k.includes("mention")) return "mention";
  if (k === "approval_requested" || /decision|ask_user|needs_input/.test(k)) return "decision";
  if (/sign_?in|oauth|token_expir|credential|reauth|expired|revoked/.test(k)) return "sign_in";
  if (/credit|budget|quota|billing|payment|spend|cost/.test(k)) return "credits";
  if (/fail|error|dead_letter/.test(k) || severity === "critical") return "failure";
  if (/routine|scheduled_job|cron/.test(k) && /complet|finish|done|succe|ran/.test(k)) return "routine";
  return null;
}

/** Map an explicit `alert_kind` field, or a stable notification-id prefix, to an alert kind. */
export function alertKindForPush(explicit: unknown, notificationId?: string | null): NotificationAlertKind | null {
  if (typeof explicit === "string" && (NOTIFICATION_ALERT_KINDS as readonly string[]).includes(explicit)) return explicit as NotificationAlertKind;
  const id = notificationId ?? "";
  if (id.startsWith("managed-cost-alert:")) return "credits";
  if (id.startsWith("approval:")) return "decision";
  if (id.startsWith("mention:")) return "mention";
  return null;
}

/** Whether the user's digest is due at `now`: enabled, local time at or past the chosen time, and
 *  not yet sent for today's local date. */
export function isDigestDue(prefs: NotificationPreferences, lastLocalDate: string | null, now: number): { due: boolean; localDate: string } {
  const clock = localClock(prefs.timezone, now);
  const due = prefs.digest.enabled && clock.minutes >= minutesOf(prefs.digest.time) && lastLocalDate !== clock.date;
  return { due, localDate: clock.date };
}

/** The address a member's digest email may go to: only a current member's own verified address.
 *  Binds: space id, tenant id, user id. */
export const VERIFIED_MEMBER_EMAIL_SQL = `SELECT p.email FROM space_members m
  JOIN spaces s ON s.id = m.space_id AND s.tenant_id = m.tenant_id AND s.status = 'active'
  JOIN product_end_users p ON p.product_space_id = s.product_id AND p.end_user_id = m.end_user_id
  WHERE m.space_id = ? AND m.tenant_id = ? AND m.end_user_id = ? AND m.suspended_at IS NULL
    AND p.email_verified_at IS NOT NULL AND p.suspended_at IS NULL AND p.deleted_at IS NULL`;
