// Client helpers for the Activity page's notification preferences: merge an update for the
// optimistic view, and turn an API failure into words a person can act on.
import type { NotificationPreferences, NotificationPreferencesUpdate } from "@/lib/api";

export function mergePreferences(current: NotificationPreferences, update: NotificationPreferencesUpdate): NotificationPreferences {
  return {
    alerts: { ...current.alerts, ...(update.alerts ?? {}) },
    quiet_hours: { ...current.quiet_hours, ...(update.quiet_hours ?? {}) },
    digest: { ...current.digest, ...(update.digest ?? {}) },
    timezone: update.timezone ?? current.timezone,
  };
}

const MESSAGES: Record<string, string> = {
  quiet_hours_empty_window: "Quiet hours need different start and end times.",
  timezone_invalid: "That time zone isn't recognised.",
  digest_channel_unavailable: "The digest can't be delivered that way.",
  digest_email_unverified: "Verify your email address first, then turn this on.",
  digest_time_invalid: "Pick a time for the digest.",
  quiet_hours_start_invalid: "Pick a start time for quiet hours.",
  quiet_hours_end_invalid: "Pick an end time for quiet hours.",
};

export function preferenceErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  for (const [code, text] of Object.entries(MESSAGES)) if (raw.includes(code)) return text;
  return "Couldn't save that change. It has been undone; try again.";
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
