import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  alertKindForActivity,
  alertKindForPush,
  decidePushDelivery,
  defaultNotificationPreferences,
  isDigestDue,
  isInQuietHours,
  notificationPreferencesFromRow,
  validateNotificationPreferences,
} from "./index.js";

describe("notification preference defaults", () => {
  it("reproduce the pre-preference behaviour: every push on, no quiet hours, no digest", () => {
    const prefs = notificationPreferencesFromRow(null);
    expect(prefs).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(Object.values(prefs.alerts).every(Boolean)).toBe(true);
    expect(prefs.quiet_hours.enabled).toBe(false);
    expect(prefs.digest.enabled).toBe(false);
    for (const kind of [null, "decision", "failure", "sign_in", "credits", "routine"] as const) {
      expect(decidePushDelivery(prefs, kind, Date.parse("2026-01-15T03:00:00Z"))).toEqual({ deliver: true });
    }
  });

  it("returns an independent copy", () => {
    const a = defaultNotificationPreferences();
    a.alerts.decision = false;
    expect(DEFAULT_NOTIFICATION_PREFERENCES.alerts.decision).toBe(true);
  });
});

describe("validateNotificationPreferences", () => {
  it("merges a partial update over the base", () => {
    const result = validateNotificationPreferences({ alerts: { routine: false }, timezone: "Europe/Paris" });
    expect(result.ok && result.value.alerts).toEqual({ decision: true, mention: true, failure: true, sign_in: true, credits: true, routine: false });
    expect(result.ok && result.value.timezone).toBe("Europe/Paris");
  });
  it("rejects unknown fields, bad times, bad zones and unavailable channels", () => {
    expect(validateNotificationPreferences({ nope: 1 })).toEqual({ ok: false, error: "unknown_field:nope" });
    expect(validateNotificationPreferences({ alerts: { spam: true } }).ok).toBe(false);
    expect(validateNotificationPreferences({ quiet_hours: { start: "25:00" } }).ok).toBe(false);
    expect(validateNotificationPreferences({ quiet_hours: { enabled: true, start: "08:00", end: "08:00" } }).ok).toBe(false);
    expect(validateNotificationPreferences({ timezone: "Mars/Base" }).ok).toBe(false);
    expect(validateNotificationPreferences({ digest: { channel: "whatsapp" } })).toEqual({ ok: false, error: "digest_channel_unavailable" });
  });
});

describe("isInQuietHours", () => {
  const overnight = { quiet_hours: { enabled: true, start: "22:00", end: "07:00" }, timezone: "America/New_York" };
  it("wraps past midnight in the user's zone", () => {
    expect(isInQuietHours(overnight, Date.parse("2026-01-15T03:00:00Z"))).toBe(true); // 22:00 local, start inclusive
    expect(isInQuietHours(overnight, Date.parse("2026-01-15T08:30:00Z"))).toBe(true); // 03:30 local
    expect(isInQuietHours(overnight, Date.parse("2026-01-15T11:59:00Z"))).toBe(true); // 06:59 local
    expect(isInQuietHours(overnight, Date.parse("2026-01-15T12:00:00Z"))).toBe(false); // 07:00 local, end exclusive
    expect(isInQuietHours(overnight, Date.parse("2026-01-15T02:59:00Z"))).toBe(false); // 21:59 local
  });
  it("handles a same-day window", () => {
    const day = { quiet_hours: { enabled: true, start: "09:00", end: "17:00" }, timezone: "UTC" };
    expect(isInQuietHours(day, Date.parse("2026-01-15T09:00:00Z"))).toBe(true);
    expect(isInQuietHours(day, Date.parse("2026-01-15T17:00:00Z"))).toBe(false);
  });
  it("is never quiet when disabled or empty", () => {
    expect(isInQuietHours({ ...overnight, quiet_hours: { ...overnight.quiet_hours, enabled: false } }, Date.parse("2026-01-15T08:30:00Z"))).toBe(false);
    expect(isInQuietHours({ quiet_hours: { enabled: true, start: "08:00", end: "08:00" }, timezone: "UTC" }, Date.parse("2026-01-15T08:00:00Z"))).toBe(false);
  });
});

describe("decidePushDelivery", () => {
  const quietNow = Date.parse("2026-01-15T23:00:00Z");
  const prefs = { ...defaultNotificationPreferences(), quiet_hours: { enabled: true, start: "22:00", end: "07:00" } };
  it("skips kinds switched off", () => {
    const off = { ...defaultNotificationPreferences(), alerts: { ...DEFAULT_NOTIFICATION_PREFERENCES.alerts, routine: false } };
    expect(decidePushDelivery(off, "routine", Date.parse("2026-01-15T12:00:00Z"))).toEqual({ deliver: false, reason: "alert_disabled" });
    expect(decidePushDelivery(off, "decision", Date.parse("2026-01-15T12:00:00Z"))).toEqual({ deliver: true });
  });
  it("during quiet hours only lets payment and failure kinds through", () => {
    expect(decidePushDelivery(prefs, "failure", quietNow)).toEqual({ deliver: true });
    expect(decidePushDelivery(prefs, "credits", quietNow)).toEqual({ deliver: true });
    expect(decidePushDelivery(prefs, "decision", quietNow)).toEqual({ deliver: false, reason: "quiet_hours" });
    expect(decidePushDelivery(prefs, null, quietNow)).toEqual({ deliver: false, reason: "quiet_hours" });
  });
});

describe("kind classification", () => {
  it("maps activity kinds to switches", () => {
    expect(alertKindForActivity("approval_requested")).toBe("decision");
    expect(alertKindForActivity("run_failed")).toBe("failure");
    expect(alertKindForActivity("connector_token_expired")).toBe("sign_in");
    expect(alertKindForActivity("credits_threshold")).toBe("credits");
    expect(alertKindForActivity("routine_completed")).toBe("routine");
    expect(alertKindForActivity("note", "critical")).toBe("failure");
    expect(alertKindForActivity("note")).toBeNull();
  });
  it("maps push fields and stable id prefixes", () => {
    expect(alertKindForPush("routine")).toBe("routine");
    expect(alertKindForPush("bogus", "managed-cost-alert:1")).toBe("credits");
    expect(alertKindForPush(undefined, "assistant-event:1")).toBeNull();
  });
});

describe("isDigestDue", () => {
  const prefs = { ...defaultNotificationPreferences(), timezone: "Asia/Tokyo", digest: { enabled: true, time: "08:00", channel: "in_app" as const } };
  it("is due once per local day at or after the chosen time", () => {
    expect(isDigestDue(prefs, null, Date.parse("2026-01-14T22:59:00Z"))).toEqual({ due: false, localDate: "2026-01-15" }); // 07:59 JST
    expect(isDigestDue(prefs, null, Date.parse("2026-01-14T23:00:00Z"))).toEqual({ due: true, localDate: "2026-01-15" });
    expect(isDigestDue(prefs, "2026-01-15", Date.parse("2026-01-15T05:00:00Z")).due).toBe(false);
    expect(isDigestDue({ ...prefs, digest: { ...prefs.digest, enabled: false } }, null, Date.parse("2026-01-15T05:00:00Z")).due).toBe(false);
  });
});

describe("@mention alerts (D22.W12, 11.G6)", () => {
  it("is its own switch, on by default, and held by quiet hours", () => {
    expect(defaultNotificationPreferences().alerts.mention).toBe(true);
    expect(alertKindForPush("mention")).toBe("mention");
    expect(alertKindForPush(undefined, "mention:t1:m1:u1")).toBe("mention");
    expect(alertKindForActivity("chat_mention")).toBe("mention");
    const off = validateNotificationPreferences({ alerts: { mention: false } });
    expect(off.ok && off.value.alerts.mention).toBe(false);
    if (off.ok) expect(decidePushDelivery(off.value, "mention", 0)).toEqual({ deliver: false, reason: "alert_disabled" });
  });

  it("reads a row from before the column existed as on", () => {
    expect(notificationPreferencesFromRow({ alert_decision: 1 } as never).alerts.mention).toBe(true);
    expect(notificationPreferencesFromRow({ alert_mention: 0 } as never).alerts.mention).toBe(false);
  });
});
