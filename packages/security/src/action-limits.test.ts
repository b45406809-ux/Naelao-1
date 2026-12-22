import { describe, expect, it } from "vitest";
import { actionKind, checkActionLimits } from "./action-limits.js";
import { compareStructuredLimits } from "./structured-limits.js";

const at = Date.UTC(2026, 11, 22, 12, 0);
const check = (limits: Parameters<typeof checkActionLimits>[0], name: string, params: Record<string, unknown>, extra: Partial<Parameters<typeof checkActionLimits>[1]> = {}) => {
  const verdict = checkActionLimits(limits, { name, params, nowMs: at, ...extra });
  return verdict.allowed ? "ok" : verdict.code;
};

describe("D14.M1.4 action limits", () => {
  it("blocks a payment one minor unit over the limit, in another currency, or with no readable amount", () => {
    const limits = { maxAmountMinor: 5000, currency: "USD" };
    expect(check(limits, "stripe.charge", { amount: 5000, currency: "usd" })).toBe("ok");
    expect(check(limits, "stripe.charge", { amount: 5001, currency: "usd" })).toBe("amount_over_limit");
    expect(check(limits, "payments.transfer", { amount: 10, currency: "eur" })).toBe("currency_mismatch");
    expect(check(limits, "stripe.charge", { amount: "ten" })).toBe("amount_unknown");
    expect(check(limits, "mcp.call", { tool: "create_refund", arguments: { amount: 9000, currency: "usd" } })).toBe("amount_over_limit");
  });
  it("allows only listed recipients and domains, on every address", () => {
    const limits = { recipientAllowlist: ["ann@x.test"], domainsAllowlist: ["customer.test"] };
    expect(check(limits, "mail.send", { to: "Ann <Ann@x.test>, bo@customer.test" })).toBe("ok");
    expect(check(limits, "mail.send", { to: "ann@x.test", bcc: ["eve@evil.test"] })).toBe("recipient_not_allowed");
    expect(check(limits, "email.send", { subject: "hi" })).toBe("recipient_unknown");
    expect(check(limits, "email.send", { to: "eve@customer.test.evil.test" })).toBe("recipient_not_allowed");
    expect(check(limits, "drive.share", { to: "eve@evil.test" })).toBe("ok");
  });
  it("applies the daily count and quiet hours to messages only", () => {
    expect(check({ maxMessagesPerDay: 2 }, "mail.send", { to: "a@x.test" }, { messagesToday: 2 })).toBe("message_limit_reached");
    const quiet = { quietHours: { start: "22:00", end: "13:00" } };
    expect(check(quiet, "mail.send", { to: "a@x.test" })).toBe("quiet_hours");
    expect(check(quiet, "stripe.charge", { amount: 1 })).toBe("ok");
    expect(check({ quietHours: { start: "09:00", end: "17:00", timeZone: "Asia/Tokyo" } }, "mail.send", { to: "a@x.test" })).toBe("ok");
  });
  it("refuses a compound shell command that sends or pays while such a limit is set", () => {
    expect(check({ maxAmountMinor: 1 }, "Bash.platform_commands", {}, { shellWords: ["echo", "stripe"] })).toBe("unreadable_command");
    expect(check({ maxAmountMinor: 1 }, "Bash.platform_commands", {}, { shellWords: ["mail"] })).toBe("ok");
    expect(check({}, "Bash.platform_commands", {}, { shellWords: ["mail", "stripe"] })).toBe("ok");
    expect(actionKind("agent.send", {})).toBe("other");
  });
  it("treats raising a cap, widening a list or moving quiet hours as loosening", () => {
    expect(compareStructuredLimits({ maxAmountMinor: 100 }, { maxAmountMinor: 101 })).toBe("loosen");
    expect(compareStructuredLimits({ maxAmountMinor: 100 }, { maxAmountMinor: 99 })).toBe("tighten");
    expect(compareStructuredLimits({ recipientAllowlist: ["a@x.test"] }, { recipientAllowlist: ["a@x.test"], domainsAllowlist: ["x.test"] })).toBe("loosen");
    expect(compareStructuredLimits({ quietHours: { start: "22:00", end: "07:00" } }, {})).not.toBe("tighten");
    expect(compareStructuredLimits({}, { maxMessagesPerDay: 5 })).toBe("tighten");
  });
});
