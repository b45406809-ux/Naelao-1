import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { evaluatePlanCreditWindowShadow } from "./credit-window-shadow.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const USAGE = `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT,quantity INTEGER,
  recorded_at TEXT NOT NULL,charge_micros INTEGER,payer_kind TEXT)`;
const RESERVATIONS = `CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,
  status TEXT NOT NULL,max_charge_micros INTEGER,created_at TEXT NOT NULL,expires_at TEXT NOT NULL)`;

describe("plan credit window shadow", () => {
  it("counts plan charges and active holds, ignores wallet/top-up charges, and reports rolling reset times", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS, readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8")]);
    db.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,payer_kind) VALUES
      ('plan','org-a','space-a','llm_tokens',10,'2026-12-08T10:00:00.000Z',990000,'plan_quota'),
      ('topup','org-a','space-a','llm_tokens',10,'2026-12-08T10:30:00.000Z',800000,'consumer_credits'),
      ('other-space','org-a','space-b','llm_tokens',10,'2026-12-08T10:45:00.000Z',500000,'plan_quota');
      INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,status,max_charge_micros,created_at,expires_at)
      VALUES('active-hold','org-a','space-a','held-run','held',5000,'2026-12-08T10:40:00.000Z','2026-12-08T12:00:00.000Z'),
            ('expired-hold','org-a','space-a','old-run','held',900000,'2026-12-08T10:50:00.000Z','2026-12-08T10:59:00.000Z')`);
    const decisions = await evaluatePlanCreditWindowShadow(db as never, "org-a", "space-a", "reservation-new", "run-new", 20_000, {
      plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z", included_credits: 1_000,
        window_credits: { per5h: 100, perDay: 100, perWeek: 100 } },
    }, new Date("2026-12-08T11:00:00.000Z"));
    expect(decisions).toHaveLength(3);
    expect(decisions[0]).toMatchObject({ window: "5h", allowed: false, used: 995_000, requested: 20_000, resetsAt: "2026-12-08T15:00:00.000Z" });
    expect(decisions[1]).toMatchObject({ window: "day", allowed: false, used: 995_000, resetsAt: "2026-12-09T00:00:00.000Z" });
    expect(decisions[2]).toMatchObject({ window: "week", allowed: false, used: 995_000, resetsAt: "2026-12-15T10:00:00.000Z" });
    expect(db.db.prepare("SELECT reservation_id,run_id,would_refuse FROM billing_shadow_decisions").get())
      .toEqual({ reservation_id: "reservation-new", run_id: "run-new", would_refuse: 1 });
  });

  it("reports the earliest daily reset when an active hold expiry restores room", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS, readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8")]);
    db.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,payer_kind) VALUES
      ('day-charge','org-a','space-a','llm_tokens',10,'2026-12-08T10:00:00.000Z',980000,'plan_quota');
      INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,status,max_charge_micros,created_at,expires_at)
      VALUES('day-hold','org-a','space-a','held-run','held',25000,'2026-12-08T10:40:00.000Z','2026-12-08T12:00:00.000Z')`);
    const decisions = await evaluatePlanCreditWindowShadow(db as never, "org-a", "space-a", "reservation-next", "run-next", 10_000, {
      plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z", included_credits: 1_000,
        window_credits: { per5h: 1_000, perDay: 100, perWeek: 1_000 } },
    }, new Date("2026-12-08T11:00:00.000Z"));
    expect(decisions.find((decision) => decision.window === "day")).toMatchObject({
      allowed: false, used: 1_005_000, requested: 10_000, limit: 1_000_000, resetsAt: "2026-12-08T12:00:00.000Z",
    });
  });

  it("starts a new UTC day at midnight and excludes the prior day's charge", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS, readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8")]);
    db.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,payer_kind) VALUES
      ('prior-day','org-a','space-a','llm_tokens',10,'2026-12-08T23:59:59.999Z',900000,'plan_quota'),
      ('new-day','org-a','space-a','llm_tokens',10,'2026-12-09T00:00:00.000Z',200000,'plan_quota')`);
    const decisions = await evaluatePlanCreditWindowShadow(db as never, "org-a", "space-a", "reservation-midnight", "run-midnight", 0, {
      plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z", included_credits: 1_000,
        window_credits: { per5h: 1_000, perDay: 100, perWeek: 1_000 } },
    }, new Date("2026-12-09T00:00:00.000Z"));
    expect(decisions.find((decision) => decision.window === "day")).toMatchObject({
      allowed: true, used: 200_000, resetsAt: "2026-12-10T00:00:00.000Z",
    });
  });
});
