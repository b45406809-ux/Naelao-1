import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { evaluatePlanCreditWindowShadow } from "./credit-window-shadow.js";

const MIGRATION = readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8");

describe("synthetic multi-tenant credit-window shadow replay", () => {
  it("replays plan charges, top-ups, holds and cross-Space isolation into persistent decisions", async () => {
    const db = createFakeD1([
      `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,event_type TEXT,quantity INTEGER,
        recorded_at TEXT NOT NULL,charge_micros INTEGER,payer_kind TEXT NOT NULL)`,
      `CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,
        status TEXT NOT NULL,max_charge_micros INTEGER,created_at TEXT NOT NULL,expires_at TEXT NOT NULL)`,
      MIGRATION,
    ]);
    const recorded = "2026-12-08T10:00:00.000Z";
    const insertUsage = db.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,payer_kind)
      VALUES(?, ?, ?, 'llm_tokens', 1, ?, ?, ?)`);
    for (let i = 0; i < 300; i++) insertUsage.run(`a-plan-${i}`, "org-a", "space-a", recorded, 3_000, "plan_quota");
    for (let i = 0; i < 50; i++) insertUsage.run(`a-topup-${i}`, "org-a", "space-a", recorded, 8_000, "consumer_credits");
    for (let i = 0; i < 200; i++) insertUsage.run(`b-plan-${i}`, "org-b", "space-b", recorded, 1_000, "plan_quota");
    for (let i = 0; i < 1_000; i++) insertUsage.run(`c-other-space-${i}`, "org-c", "space-c-other", recorded, 1_000, "plan_quota");
    db.db.exec(`INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,status,max_charge_micros,created_at,expires_at) VALUES
      ('a-hold','org-a','space-a','run-a','held',50000,'2026-12-08T10:45:00.000Z','2026-12-08T12:00:00.000Z'),
      ('b-hold','org-b','space-b','run-b','held',100000,'2026-12-08T10:45:00.000Z','2026-12-08T12:00:00.000Z')`);
    const projection = { plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z",
      included_credits: 100, window_credits: { per5h: 100, perDay: 100, perWeek: 100 } } };
    const now = new Date("2026-12-08T11:00:00.000Z");
    const scenarios = [
      { org: "org-a", space: "space-a", reservation: "replay-a", run: "run-a-new", request: 100_000, expected: false },
      { org: "org-b", space: "space-b", reservation: "replay-b", run: "run-b-new", request: 100_000, expected: true },
      { org: "org-c", space: "space-c", reservation: "replay-c", run: "run-c-new", request: 100_000, expected: true },
    ];
    const outcomes = [];
    for (const scenario of scenarios) {
      const decisions = await evaluatePlanCreditWindowShadow(db as never, scenario.org, scenario.space, scenario.reservation,
        scenario.run, scenario.request, projection, now);
      outcomes.push({ org: scenario.org, allowedWindows: decisions.filter((d) => d.allowed).length,
        refusedWindows: decisions.filter((d) => !d.allowed).length, expected: scenario.expected });
      expect(decisions.every((decision) => decision.allowed === scenario.expected)).toBe(true);
    }
    expect(outcomes).toEqual([
      { org: "org-a", allowedWindows: 0, refusedWindows: 3, expected: false },
      { org: "org-b", allowedWindows: 3, refusedWindows: 0, expected: true },
      { org: "org-c", allowedWindows: 3, refusedWindows: 0, expected: true },
    ]);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM usage_events").get()).toEqual({ n: 1_550 });
    expect(db.db.prepare("SELECT org_id,would_refuse FROM billing_shadow_decisions ORDER BY org_id").all())
      .toEqual([{ org_id: "org-a", would_refuse: 1 }, { org_id: "org-b", would_refuse: 0 }, { org_id: "org-c", would_refuse: 0 }]);
  });
});
