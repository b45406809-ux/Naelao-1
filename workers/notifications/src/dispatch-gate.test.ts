// D18.8.2 / D18.8.3: /internal/notify must honour the catalogue kind's channel preferences and quiet
// hours before any provider egress. These tests pin the pure decision; index.ts wires it in.
import { describe, expect, it } from "vitest";
import { evaluateDispatchGate, type DispatchGateInput } from "./dispatch-gate.js";

const quietUtc = { start: "22:00", end: "07:00", timeZone: "UTC" };
const base = (over: Partial<DispatchGateInput>): DispatchGateInput => ({
  kind: "run_failed",
  channel: "email",
  userChannels: null,
  spaceChannels: null,
  mutedUntil: null,
  quiet: null,
  now: new Date("2026-12-16T12:00:00.000Z"),
  ...over,
});

describe("D18.8.2 channel preferences at dispatch", () => {
  it("refuses a channel the user has not chosen for a non-critical kind", () => {
    const result = evaluateDispatchGate(base({ userChannels: ["in_app"] }));
    expect(result).toEqual({ allow: false, reason: "channel_not_preferred" });
  });

  it("allows a channel the user chose", () => {
    expect(evaluateDispatchGate(base({ userChannels: ["in_app", "email"] }))).toEqual({ allow: true });
  });

  it("falls back to the Space default when the user has no override", () => {
    expect(evaluateDispatchGate(base({ spaceChannels: ["email"] }))).toEqual({ allow: true });
    expect(evaluateDispatchGate(base({ spaceChannels: ["push"] }))).toEqual({
      allow: false,
      reason: "channel_not_preferred",
    });
  });

  it("uses the catalogue default when neither user nor Space set channels", () => {
    // run_failed defaults to in_app + push, so email is not chosen.
    expect(evaluateDispatchGate(base({ channel: "email" }))).toEqual({
      allow: false,
      reason: "channel_not_preferred",
    });
    expect(evaluateDispatchGate(base({ channel: "push" }))).toEqual({ allow: true });
  });

  it("maps web_push to the push preference", () => {
    expect(evaluateDispatchGate(base({ channel: "web_push" as never, userChannels: ["email"] }))).toEqual({
      allow: false,
      reason: "channel_not_preferred",
    });
  });

  it("does not gate chat channels on preferences (no preference channel maps to them)", () => {
    expect(evaluateDispatchGate(base({ channel: "slack" as never, userChannels: ["email"] }))).toEqual({ allow: true });
  });

  it("refuses every non-critical send while the kind is muted", () => {
    const future = "2026-12-17T00:00:00.000Z";
    expect(evaluateDispatchGate(base({ userChannels: ["email"], mutedUntil: future }))).toEqual({
      allow: false,
      reason: "muted",
    });
  });

  it("ignores mutes for critical kinds", () => {
    const result = evaluateDispatchGate(base({
      kind: "channel_extension_session_save_failed",
      channel: "email",
      userChannels: ["in_app"],
      mutedUntil: "2026-12-17T00:00:00.000Z",
    }));
    expect(result).toEqual({ allow: true });
  });
});

describe("D18.8.3 quiet hours at dispatch", () => {
  it("defers an email for a non-critical kind to the end of the quiet window", () => {
    const result = evaluateDispatchGate(base({
      userChannels: ["email"],
      quiet: quietUtc,
      now: new Date("2026-12-16T23:30:00.000Z"),
    }));
    expect(result).toEqual({
      allow: false,
      reason: "quiet_hours",
      deliverAfter: "2026-12-17T07:00:00.000Z",
    });
  });

  it("allows the same send outside the window", () => {
    expect(evaluateDispatchGate(base({ userChannels: ["email"], quiet: quietUtc }))).toEqual({ allow: true });
  });

  it("never defers critical kinds", () => {
    const result = evaluateDispatchGate(base({
      kind: "channel_extension_session_save_failed",
      channel: "email",
      userChannels: ["email"],
      quiet: quietUtc,
      now: new Date("2026-12-16T23:30:00.000Z"),
    }));
    expect(result).toEqual({ allow: true });
  });

  it("leaves push to the push preference gate, which already applies quiet hours", () => {
    const result = evaluateDispatchGate(base({
      channel: "push",
      userChannels: ["push"],
      quiet: quietUtc,
      now: new Date("2026-12-16T23:30:00.000Z"),
    }));
    expect(result).toEqual({ allow: true });
  });

  it("applies quiet hours to chat channels", () => {
    const result = evaluateDispatchGate(base({
      channel: "telegram" as never,
      quiet: quietUtc,
      now: new Date("2026-12-16T23:30:00.000Z"),
    }));
    expect(result).toMatchObject({ allow: false, reason: "quiet_hours" });
  });
});
