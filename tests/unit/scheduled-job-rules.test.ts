// D09.M1.4 / D09.M1.5 — ScheduledJobRulesV1 validation (T0-9, T0-10) and the tighten/loosen
// direction classifier (T0-12..T0-14). Both are pure functions in packages/security.

import { describe, it, expect } from "vitest";
import {
  parseScheduledJobRulesV1, compareRules, type ScheduledJobRulesV1, type ComparableScheduledJobRevision,
} from "../../packages/security/src/scheduled-job-rules.js";

function baseRules(over: Partial<ScheduledJobRulesV1> = {}): ScheduledJobRulesV1 {
  return {
    max_run_credits: 50,
    max_runs_per_day: 24,
    allowed_actions: ["notifications.send"],
    denied_actions: [],
    outbound: { channels: ["email"], recipient_allowlist: ["contact_hash_0001abcd"], max_messages_per_run: 3, max_messages_per_day: 10 },
    quiet_hours: null,
    active_window: null,
    expires_after_runs: null,
    ...over,
  };
}

// Deterministic PRNG so the 50 generated rule sets are reproducible across runs.
function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

function generateRules(rand: () => number): ScheduledJobRulesV1 {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const subset = (xs: string[]) => [...new Set(xs.filter(() => rand() < 0.5))].sort();
  const hh = (n: number) => String(n).padStart(2, "0");
  const actions = ["notifications.send", "docs.write", "email.send", "crm.update", "tasks.create"];
  const hasQuiet = rand() < 0.5;
  const hasWindow = rand() < 0.3;
  const start = Math.floor(rand() * 1e10) + 1_700_000_000_000;
  return {
    max_run_credits: 1 + Math.floor(rand() * 999_999),
    max_runs_per_day: 1 + Math.floor(rand() * 1440),
    allowed_actions: subset(actions),
    denied_actions: subset(actions),
    outbound: {
      channels: subset(["email", "sms", "whatsapp"]),
      recipient_allowlist: subset(["contact_hash_aaaa0001", "contact_hash_bbbb0002", "contact_hash_cccc0003"]),
      max_messages_per_run: Math.floor(rand() * 1000),
      max_messages_per_day: Math.floor(rand() * 10_000),
    },
    quiet_hours: hasQuiet ? { start: `${hh(Math.floor(rand() * 24))}:00`, end: `${hh(Math.floor(rand() * 24))}:30`, tz: pick(["UTC", "Europe/Paris", "Asia/Tokyo"]) } : null,
    active_window: hasWindow ? { start_at: new Date(start).toISOString(), end_at: new Date(start + 86_400_000).toISOString() } : null,
    expires_after_runs: rand() < 0.3 ? 1 + Math.floor(rand() * 500) : null,
  };
}

describe("T0-9 ScheduledJobRulesV1 schema round-trip", () => {
  it("accepts 50 generated rule sets and parse(serialise(x)) equals x", () => {
    const rand = prng(42);
    for (let i = 0; i < 50; i++) {
      const rules = generateRules(rand);
      const parsed = parseScheduledJobRulesV1(JSON.parse(JSON.stringify(rules)));
      expect(parsed.ok, `case ${i}: ${parsed.ok ? "" : parsed.reason}`).toBe(true);
      if (parsed.ok) expect(parsed.rules).toEqual(rules);
    }
  });

  it("defaults missing fields: 50 credits, 24 runs/day, empty lists, no windows", () => {
    const parsed = parseScheduledJobRulesV1({});
    expect(parsed).toMatchObject({ ok: true, rules: {
      max_run_credits: 50, max_runs_per_day: 24, allowed_actions: [], denied_actions: [],
      quiet_hours: null, active_window: null, expires_after_runs: null,
    } });
  });
});

describe("T0-10 ScheduledJobRulesV1 adversarial values", () => {
  const bad: Array<[string, unknown]> = [
    ["max_run_credits 1e12", { max_run_credits: 1e12 }],
    ["max_run_credits negative", { max_run_credits: -1 }],
    ["max_run_credits zero (must be >= 1)", { max_run_credits: 0 }],
    ["max_run_credits float", { max_run_credits: 1.5 }],
    ["max_run_credits string", { max_run_credits: "50" }],
    ["max_run_credits NaN", { max_run_credits: Number.NaN }],
    ["max_run_credits Infinity", { max_run_credits: Number.POSITIVE_INFINITY }],
    ["max_runs_per_day above 1440", { max_runs_per_day: 1441 }],
    ["unknown top-level key", { max_run_credits: 50, extra: true }],
    ["unknown outbound key", { outbound: { max_messages_per_run: 1, bcc: ["x"] } }],
    ["bad quiet hour format", { quiet_hours: { start: "25:00", end: "07:00", tz: "UTC" } }],
    ["bad IANA zone", { quiet_hours: { start: "22:00", end: "07:00", tz: "Mars/Olympus" } }],
    ["action id with spaces", { allowed_actions: ["send mail"] }],
    ["non-object input", "rules"],
    ["array input", []],
  ];
  for (const [name, value] of bad) {
    it(`rejects ${name}`, () => {
      const result = parseScheduledJobRulesV1(value);
      expect(result.ok).toBe(false);
    });
  }
});

describe("T0-12 compareRules table (field pairs)", () => {
  const b = baseRules();
  const table: Array<[string, ScheduledJobRulesV1, ScheduledJobRulesV1, string]> = [
    ["credits lower", b, baseRules({ max_run_credits: 10 }), "tighten"],
    ["credits higher", b, baseRules({ max_run_credits: 500 }), "loosen"],
    ["runs/day lower", b, baseRules({ max_runs_per_day: 2 }), "tighten"],
    ["runs/day higher", b, baseRules({ max_runs_per_day: 96 }), "loosen"],
    ["allowed actions subset", b, baseRules({ allowed_actions: [] }), "tighten"],
    ["allowed actions added", b, baseRules({ allowed_actions: ["notifications.send", "docs.write"] }), "loosen"],
    ["denied actions added", b, baseRules({ denied_actions: ["email.send"] }), "tighten"],
    ["denied actions removed", baseRules({ denied_actions: ["email.send"] }), b, "loosen"],
    ["channel removed", b, baseRules({ outbound: { ...b.outbound, channels: [] } }), "tighten"],
    ["channel added", b, baseRules({ outbound: { ...b.outbound, channels: ["email", "sms"] } }), "loosen"],
    ["recipient removed", b, baseRules({ outbound: { ...b.outbound, recipient_allowlist: [] } }), "tighten"],
    ["recipient added", b, baseRules({ outbound: { ...b.outbound, recipient_allowlist: ["contact_hash_0001abcd", "contact_hash_zzzz9999"] } }), "loosen"],
    ["per-run messages lower", b, baseRules({ outbound: { ...b.outbound, max_messages_per_run: 1 } }), "tighten"],
    ["per-run messages higher", b, baseRules({ outbound: { ...b.outbound, max_messages_per_run: 30 } }), "loosen"],
    ["per-day messages lower", b, baseRules({ outbound: { ...b.outbound, max_messages_per_day: 1 } }), "tighten"],
    ["per-day messages higher", b, baseRules({ outbound: { ...b.outbound, max_messages_per_day: 500 } }), "loosen"],
    ["quiet hours added", b, baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }), "tighten"],
    ["quiet hours removed", baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }), b, "loosen"],
    ["quiet window widened", baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }),
      baseRules({ quiet_hours: { start: "21:00", end: "08:00", tz: "UTC" } }), "tighten"],
    ["quiet window narrowed", baseRules({ quiet_hours: { start: "21:00", end: "08:00", tz: "UTC" } }),
      baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }), "loosen"],
    ["quiet window same", baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }),
      baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }), "neutral"],
    ["quiet tz changed", baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }),
      baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "Europe/Paris" } }), "loosen"],
    ["active window added", b, baseRules({ active_window: { start_at: "2027-01-01T00:00:00.000Z", end_at: "2027-02-01T00:00:00.000Z" } }), "tighten"],
    ["active window removed", baseRules({ active_window: { start_at: "2027-01-01T00:00:00.000Z", end_at: "2027-02-01T00:00:00.000Z" } }), b, "loosen"],
    ["active window shortened", baseRules({ active_window: { start_at: "2027-01-01T00:00:00.000Z", end_at: "2027-02-01T00:00:00.000Z" } }),
      baseRules({ active_window: { start_at: "2027-01-10T00:00:00.000Z", end_at: "2027-01-20T00:00:00.000Z" } }), "tighten"],
    ["active window shifted", baseRules({ active_window: { start_at: "2027-01-01T00:00:00.000Z", end_at: "2027-02-01T00:00:00.000Z" } }),
      baseRules({ active_window: { start_at: "2027-01-15T00:00:00.000Z", end_at: "2027-03-01T00:00:00.000Z" } }), "mixed"],
    ["expiry added", b, baseRules({ expires_after_runs: 5 }), "tighten"],
    ["expiry removed", baseRules({ expires_after_runs: 5 }), b, "loosen"],
    ["expiry lower", baseRules({ expires_after_runs: 50 }), baseRules({ expires_after_runs: 5 }), "tighten"],
    ["expiry higher", baseRules({ expires_after_runs: 5 }), baseRules({ expires_after_runs: 50 }), "loosen"],
    ["identical", b, baseRules(), "neutral"],
    ["credits lower, actions added", b, baseRules({ max_run_credits: 10, allowed_actions: ["notifications.send", "docs.write"] }), "mixed"],
    ["denied added, recipient added", b, baseRules({ denied_actions: ["email.send"], outbound: { ...b.outbound, recipient_allowlist: ["contact_hash_aaaa0001", "contact_hash_zzzz9999"] } }), "mixed"],
    ["credits same, per-day lower", b, baseRules({ outbound: { ...b.outbound, max_messages_per_day: 1 } }), "tighten"],
    ["quiet removed, credits lower", baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }), baseRules({ max_run_credits: 5 }), "mixed"],
    ["expiry removed, runs/day lower", baseRules({ expires_after_runs: 5 }), baseRules({ max_runs_per_day: 1 }), "mixed"],
    ["allowed removed, denied removed", baseRules({ denied_actions: ["email.send"] }), baseRules({ allowed_actions: [] }), "mixed"],
    ["quiet window narrowed, expiry unchanged", baseRules({ quiet_hours: { start: "21:00", end: "08:00", tz: "UTC" } }),
      baseRules({ quiet_hours: { start: "22:00", end: "07:00", tz: "UTC" } }), "loosen"],
    ["active window contained, credits same", baseRules({ active_window: { start_at: "2027-01-01T00:00:00.000Z", end_at: "2027-02-01T00:00:00.000Z" } }),
      baseRules({ active_window: { start_at: "2027-01-05T00:00:00.000Z", end_at: "2027-01-06T00:00:00.000Z" } }), "tighten"],
    ["recipient swapped", b, baseRules({ outbound: { ...b.outbound, recipient_allowlist: ["contact_hash_bbbb0002"] } }), "mixed"],
    ["channels swapped", b, baseRules({ outbound: { ...b.outbound, channels: ["sms"] } }), "mixed"],
    ["denied swapped", baseRules({ denied_actions: ["email.send"] }), baseRules({ denied_actions: ["docs.write"] }), "mixed"],
    ["per-run same, per-day same", b, baseRules(), "neutral"],
    ["expiry same", baseRules({ expires_after_runs: 5 }), baseRules({ expires_after_runs: 5 }), "neutral"],
    ["credits higher, runs/day same", b, baseRules({ max_run_credits: 75 }), "loosen"],
    ["allowed actions reordered", baseRules({ allowed_actions: ["docs.write", "email.send"] }), baseRules({ allowed_actions: ["email.send", "docs.write"] }), "neutral"],
  ];
  it("has 40 or more field pairs", () => { expect(table.length).toBeGreaterThanOrEqual(40); });
  for (const [name, oldRules, newRules, expected] of table) {
    it(`${name} -> ${expected}`, () => {
      expect(compareRules({ rules: oldRules }, { rules: newRules })).toBe(expected);
    });
  }

  it("instruction text change is neutral for the owner and loosen for anyone else (R-D09-4)", () => {
    const oldRev: ComparableScheduledJobRevision = { rules: b, instructionText: "Summarise sales." };
    const newRev: ComparableScheduledJobRevision = { rules: b, instructionText: "Summarise sales weekly." };
    expect(compareRules(oldRev, newRev, { authorIsOwner: true })).toBe("neutral");
    expect(compareRules(oldRev, newRev, { authorIsOwner: false })).toBe("loosen");
    expect(compareRules(oldRev, newRev)).toBe("loosen");
  });

  it("schedule frequency: more fires per day is loosen, fewer is tighten", () => {
    expect(compareRules({ rules: b, firesPerDay: 1 }, { rules: b, firesPerDay: 1440 })).toBe("loosen");
    expect(compareRules({ rules: b, firesPerDay: 1440 }, { rules: b, firesPerDay: 1 })).toBe("tighten");
  });
});

describe("T0-13 direction symmetry property", () => {
  it("compareRules(a,b)=tighten implies compareRules(b,a)=loosen, over 500 generated pairs", () => {
    const rand = prng(7);
    const opposite: Record<string, string> = { tighten: "loosen", loosen: "tighten", mixed: "mixed", neutral: "neutral" };
    for (let i = 0; i < 500; i++) {
      const a = generateRules(rand);
      const c = generateRules(rand);
      const ab = compareRules({ rules: a }, { rules: c });
      const ba = compareRules({ rules: c }, { rules: a });
      expect(ba, `pair ${i}`).toBe(opposite[ab]);
    }
  });
});

describe("T0-14 adversarial mixed direction", () => {
  it("daily to every-minute cron while lowering credits is mixed", () => {
    const oldRev = { rules: baseRules({ max_run_credits: 200 }), firesPerDay: 1 };
    const newRev = { rules: baseRules({ max_run_credits: 20 }), firesPerDay: 1440 };
    expect(compareRules(oldRev, newRev)).toBe("mixed");
  });
});
