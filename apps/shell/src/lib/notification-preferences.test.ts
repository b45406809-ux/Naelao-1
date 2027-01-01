import { describe, expect, it } from "vitest";
import { mergePreferences, preferenceErrorText, timeZoneOptions } from "./notification-preferences";
import type { NotificationPreferences } from "./api";

const base: NotificationPreferences = {
  alerts: { decision: true, failure: true, sign_in: true, credits: true, routine: true, mention: true },
  quiet_hours: { enabled: false, start: "22:00", end: "07:00" },
  digest: { enabled: false, time: "08:00", channel: "in_app" },
  timezone: "UTC",
};

describe("notification preference helpers", () => {
  it("merges a nested partial update without touching other fields", () => {
    const next = mergePreferences(base, { alerts: { routine: false }, quiet_hours: { enabled: true } });
    expect(next.alerts).toEqual({ ...base.alerts, routine: false });
    expect(next.quiet_hours).toEqual({ enabled: true, start: "22:00", end: "07:00" });
    expect(next.digest).toEqual(base.digest);
    expect(base.alerts.routine).toBe(true);
  });
  it("explains server validation errors and falls back to an undo message", () => {
    expect(preferenceErrorText(new Error("invalid_preferences: quiet_hours_empty_window"))).toMatch(/different start and end/);
    expect(preferenceErrorText(new Error("Network down"))).toMatch(/undone/);
  });
  it("always offers UTC and the current zone", () => {
    const zones = timeZoneOptions("Europe/Paris");
    expect(zones).toContain("UTC");
    expect(zones).toContain("Europe/Paris");
  });
});
