// Client helpers for the Activity page's notification preferences: merge an update for the
// optimistic view, and turn an API failure into words a person can act on.
import { t as st } from "@/lib/i18n/screens/words";
import type { NotificationPreferences, NotificationPreferencesUpdate } from "@/lib/api";

export function mergePreferences(current: NotificationPreferences, update: NotificationPreferencesUpdate): NotificationPreferences {
  return {
    alerts: { ...current.alerts, ...(update.alerts ?? {}) },
    quiet_hours: { ...current.quiet_hours, ...(update.quiet_hours ?? {}) },
    digest: { ...current.digest, ...(update.digest ?? {}) },
    timezone: update.timezone ?? current.timezone,
  };
}

const MESSAGES = {
  quiet_hours_empty_window: "words.pref.window",
  timezone_invalid: "words.pref.timezone",
  digest_channel_unavailable: "words.pref.channel",
  digest_email_unverified: "words.pref.email",
  digest_time_invalid: "words.pref.digestTime",
  quiet_hours_start_invalid: "words.pref.quietStart",
  quiet_hours_end_invalid: "words.pref.quietEnd",
} as const;

export function preferenceErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  for (const [code, text] of Object.entries(MESSAGES)) if (raw.includes(code)) return st(text);
  return st("words.pref.failed");
}

/** The browser's IANA zone, or UTC when it can't be read. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Zones for the picker: the runtime's list when available, always including the current value. */
export function timeZoneOptions(current: string): string[] {
  let zones: string[] = [];
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    zones = supported ? supported("timeZone") : [];
  } catch {
    zones = [];
  }
  const set = new Set(zones.length ? zones : ["UTC"]);
  set.add("UTC");
  if (current) set.add(current);
  return [...set].sort();
}

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
