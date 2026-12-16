// D09.8.10 SCHED-GATE: a scheduled run cannot exceed its revision's caps, whatever the tools do.
import { describe, expect, it } from "vitest";
import {
  evaluateScheduledJobGate,
  parseScheduledJobRulesV1,
  type ScheduledJobGateCounters,
  type ScheduledJobRulesV1,
} from "./index.js";

const rules = (overrides: Partial<ScheduledJobRulesV1> = {}, outbound: Partial<ScheduledJobRulesV1["outbound"]> = {}): ScheduledJobRulesV1 => {
  const parsed = parseScheduledJobRulesV1({ max_run_credits: 10, max_runs_per_day: 4, allowed_actions: ["calendar.read", "email.send"], ...overrides });
  if (!parsed.ok) throw new Error(parsed.reason);
  return { ...parsed.rules, outbound: { ...parsed.rules.outbound, channels: ["email"], max_messages_per_run: 2, max_messages_per_day: 5, ...outbound } };
};
const zero: ScheduledJobGateCounters = { runCreditsUsed: 0, runsToday: 0, outboundThisRun: 0, outboundToday: 0 };
const HASH = "contactHash_0123456789";

describe("D09.8.10 scheduled job action gate", () => {
  it("allows a run start under every cap and denies once runs-per-day is spent", () => {
    expect(evaluateScheduledJobGate(rules(), zero, { kind: "run_start" })).toEqual({ allow: true });
    expect(evaluateScheduledJobGate(rules(), { ...zero, runsToday: 4 }, { kind: "run_start" }))
      .toEqual({ allow: false, reason: "runs_per_day_exhausted" });
  });

  it("denies every action once the run's credit ceiling is reached", () => {
    expect(evaluateScheduledJobGate(rules(), { ...zero, runCreditsUsed: 10 }, { kind: "action", action: "calendar.read" }))
      .toEqual({ allow: false, reason: "run_credits_exhausted" });
  });

  it("denied actions win over allowed ones, and unlisted actions are refused", () => {
    const r = rules({ denied_actions: ["email.send"] });
    expect(evaluateScheduledJobGate(r, zero, { kind: "action", action: "email.send" })).toEqual({ allow: false, reason: "action_denied" });
    expect(evaluateScheduledJobGate(r, zero, { kind: "action", action: "shell.exec" })).toEqual({ allow: false, reason: "action_not_allowed" });
    expect(evaluateScheduledJobGate(r, zero, { kind: "action", action: "calendar.read" })).toEqual({ allow: true });
  });

  it("with no allowed actions at all, every action is refused (default deny)", () => {
    expect(evaluateScheduledJobGate(rules({ allowed_actions: [] }), zero, { kind: "action", action: "calendar.read" }))
      .toEqual({ allow: false, reason: "action_not_allowed" });
  });

  it("outbound messages need an allowed channel, an allowlisted recipient and room under both caps", () => {
    const send = (messages = 1, channel = "email", recipientHash: string | null = HASH) =>
      ({ kind: "action" as const, action: "email.send", outbound: { channel, recipientHash, messages } });
    expect(evaluateScheduledJobGate(rules(), zero, send(1))).toEqual({ allow: true });
    expect(evaluateScheduledJobGate(rules(), zero, send(1, "sms"))).toEqual({ allow: false, reason: "outbound_channel_denied" });
    expect(evaluateScheduledJobGate(rules({}, { recipient_allowlist: [HASH] }), zero, send(1, "email", "other_contact_0000000000")))
      .toEqual({ allow: false, reason: "recipient_not_allowed" });
    expect(evaluateScheduledJobGate(rules(), { ...zero, outboundThisRun: 2 }, send(1))).toEqual({ allow: false, reason: "outbound_run_cap" });
    expect(evaluateScheduledJobGate(rules(), { ...zero, outboundToday: 5 }, send(1))).toEqual({ allow: false, reason: "outbound_day_cap" });
  });

  it("outbound is off by default: a rules object with no outbound caps sends nothing", () => {
    const parsed = parseScheduledJobRulesV1({ allowed_actions: ["email.send"] });
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(evaluateScheduledJobGate(parsed.rules, zero, { kind: "action", action: "email.send", outbound: { channel: "email", recipientHash: HASH, messages: 1 } }))
      .toEqual({ allow: false, reason: "outbound_channel_denied" });
  });
});
