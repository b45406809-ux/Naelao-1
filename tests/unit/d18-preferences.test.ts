// D18.M2.1 (T0-4): precedence user > Space default > catalogue, over a generated table of cases.
// D18.M2.2 (partial): mutes hold non-critical kinds only; critical kinds are always delivered.
import { describe, expect, it } from "vitest";
import { NOTIFICATION_CATALOGUE, type NotificationKind } from "../../workers/notifications/src/catalogue";
import { parseChannels, resolveChannels } from "../../workers/notifications/src/preferences";

const NOW = new Date("2026-12-16T12:00:00Z");
const KINDS = Object.keys(NOTIFICATION_CATALOGUE) as NotificationKind[];
const USER_CHOICES = [null, ["in_app"], ["push", "email"]] as const;
const SPACE_CHOICES = [null, ["email"], ["in_app", "digest"]] as const;
const MUTES = [null, "2026-12-17T00:00:00Z", "2026-12-15T00:00:00Z"] as const;

describe("D18.M2.1 channel precedence (T0-4)", () => {
  const cases = KINDS.flatMap((kind) => USER_CHOICES.flatMap((user) => SPACE_CHOICES.flatMap((space) => MUTES.map((mutedUntil) => ({ kind, user, space, mutedUntil })))));

  it(`resolves all ${cases.length} generated cases by precedence`, () => {
    expect(cases.length).toBe(KINDS.length * 3 * 3 * 3);
    for (const { kind, user, space, mutedUntil } of cases) {
      const result = resolveChannels({ kind, userChannels: user, spaceChannels: space, mutedUntil, now: NOW });
      if (user) {
        expect(result).toMatchObject({ channels: user, source: "user" });
      } else if (space) {
        expect(result).toMatchObject({ channels: space, source: "space" });
      } else {
        expect(result).toMatchObject({ channels: [...NOTIFICATION_CATALOGUE[kind].defaultChannels], source: "catalogue" });
      }
      const severity = NOTIFICATION_CATALOGUE[kind].severity;
      const activeMute = !!mutedUntil && Date.parse(mutedUntil) > NOW.getTime();
      expect(result.muted).toBe(severity !== "critical" && activeMute);
    }
  });

  it("an explicit user override beats a Space default for the same kind", () => {
    expect(resolveChannels({ kind: "approval_requested", userChannels: ["in_app"], spaceChannels: ["email"], now: NOW }).channels).toEqual(["in_app"]);
  });

  it("a mute holds a non-critical kind but never a critical one", () => {
    const mutedUntil = "2026-12-17T00:00:00Z";
    expect(resolveChannels({ kind: "approval_requested", mutedUntil, now: NOW }).muted).toBe(true);
    expect(resolveChannels({ kind: "channel_extension_session_save_failed", mutedUntil, now: NOW }).muted).toBe(false);
  });
});

describe("D18.M2.1 preference input validation", () => {
  it("accepts unique known channels and rejects empty, duplicate or unknown lists", () => {
    expect(parseChannels(["in_app", "push"])).toEqual(["in_app", "push"]);
    expect(parseChannels([])).toBeNull();
    expect(parseChannels(["in_app", "in_app"])).toBeNull();
    expect(parseChannels(["sms"])).toBeNull();
    expect(parseChannels("in_app")).toBeNull();
  });
});
