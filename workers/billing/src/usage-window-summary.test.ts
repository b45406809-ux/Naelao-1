import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import { readUsageWindowSummary, type UsageWindowProjection } from "./usage-window-summary.js";

const USAGE = "CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT,recorded_at TEXT NOT NULL,charge_micros INTEGER,payer_kind TEXT,price_status TEXT)";
const RESERVATIONS = `CREATE TABLE llm_token_reservations(hold_micros INTEGER,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,max_charge_micros INTEGER,created_at TEXT NOT NULL,expires_at TEXT NOT NULL);
  CREATE TABLE decision_call_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,max_credits INTEGER NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE workflow_budget_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,credits INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL);
  CREATE TABLE managed_service_credit_reservations(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT NOT NULL,status TEXT NOT NULL,credits INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT)`;
const PLAN: UsageWindowProjection = { plan: { cycle_start: "2026-12-01T00:00:00.000Z", cycle_end: "2027-01-01T00:00:00.000Z",
  included_credits: 1_000, window_credits: { per5h: 50, perDay: 100, perWeek: 300 } } };

describe("read-only usage window summary", () => {
  it("uses tenant and Space scoped counters with exact rolling and UTC-day boundaries", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS]);
    db.db.exec("INSERT INTO usage_events(id,org_id,space_id,event_type,recorded_at,charge_micros,payer_kind,price_status) VALUES " +
      "('5h-edge','org-a','space-a','llm_tokens','2026-12-09T10:00:00.000Z',200000,'plan_quota','priced')," +
      "('5h-live','org-a','space-a','llm_tokens','2026-12-09T10:00:00.001Z',300000,'plan_quota','priced')," +
      "('day-prior','org-a','space-a','llm_tokens','2026-12-08T23:59:59.999Z',900000,'plan_quota','priced')," +
      "('day-current','org-a','space-a','llm_tokens','2026-12-09T00:00:00.000Z',100000,'plan_quota','priced')," +
      "('other-tenant','org-b','space-a','llm_tokens','2026-12-09T14:59:00.000Z',400000,'plan_quota','priced')," +
      "('other-space','org-a','space-b','llm_tokens','2026-12-09T14:59:00.000Z',400000,'plan_quota','priced')");
    db.db.exec("INSERT INTO llm_token_reservations(id,org_id,space_id,status,max_charge_micros,created_at,expires_at) VALUES " +
      "('hold','org-a','space-a','held',25000,'2026-12-09T14:40:00.000Z','2026-12-09T16:00:00.000Z')," +
      "('expired','org-a','space-a','held',999999,'2026-12-09T14:00:00.000Z','2026-12-09T14:59:59.000Z')");
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", PLAN, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows).toContainEqual({ window: "5h", status: "available", used_micros: 325000, held_micros: 25000,
      limit_micros: 500000, resets_at: "2026-12-09T15:00:00.001Z" });
    expect(result.windows).toContainEqual({ window: "day", status: "available", used_micros: 625000, held_micros: 25000,
      limit_micros: 1_000_000, resets_at: "2026-12-09T16:00:00.000Z" });
    expect(result.windows.find((row) => row.window === "cycle")).toMatchObject({ status: "unavailable", used_micros: null,
      limit_micros: null, reason: "cycle_source_attribution_unavailable" });
  });

  it("returns actual usage without inventing a limit when plan data is unavailable", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS]);
    db.db.exec("INSERT INTO usage_events(id,org_id,space_id,event_type,recorded_at,charge_micros,payer_kind,price_status) " +
      "VALUES('known','org-a','space-a','llm_tokens','2026-12-09T14:00:00.000Z',70000,'plan_quota','priced')");
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", null, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows.find((row) => row.window === "day")).toMatchObject({ status: "partial", used_micros: 70000,
      held_micros: 0, limit_micros: null, reason: "plan_unavailable" });
  });

  it("marks counters unavailable when the source tables cannot be read", async () => {
    const db = createFakeD1([]);
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", PLAN, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows.every((row) => row.status === "unavailable" && row.used_micros === null && row.limit_micros === null)).toBe(true);
    expect(result.windows[0]?.reason).toBe("usage_data_unavailable");
  });

  it("does not turn unpriced rows into zero usage", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS]);
    db.db.exec("INSERT INTO usage_events(id,org_id,space_id,event_type,recorded_at,charge_micros,payer_kind,price_status) " +
      "VALUES('unpriced','org-a','space-a','llm_tokens','2026-12-09T14:00:00.000Z',0,'plan_quota','unpriced')");
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", PLAN, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows.every((row) => row.status === "unavailable" && row.used_micros === null && row.limit_micros === null)).toBe(true);
  });

  it("does not report estimated charges as exact usage", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS]);
    db.db.exec("INSERT INTO usage_events(id,org_id,space_id,event_type,recorded_at,charge_micros,payer_kind,price_status) " +
      "VALUES('estimate','org-a','space-a','llm_tokens','2026-12-09T14:00:00.000Z',70000,'plan_quota','estimated')");
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", PLAN, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows.every((row) => row.status === "unavailable" && row.used_micros === null && row.limit_micros === null)).toBe(true);
  });

  it("does not treat legacy rows without price provenance as exact usage", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS]);
    db.db.exec("INSERT INTO usage_events(id,org_id,space_id,event_type,recorded_at,charge_micros,payer_kind,price_status) " +
      "VALUES('unknown-price','org-a','space-a','llm_tokens','2026-12-09T14:00:00.000Z',70000,'plan_quota',NULL)");
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", PLAN, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows.every((row) => row.status === "unavailable" && row.used_micros === null && row.limit_micros === null)).toBe(true);
  });

  it("includes active Decision, workflow and managed-service holds and excludes expired or other-Space holds", async () => {
    const db = createFakeD1([USAGE, RESERVATIONS]);
    db.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,recorded_at,charge_micros,payer_kind,price_status)
      VALUES('charge','org-a','space-a','llm_tokens','2026-12-09T14:00:00.000Z',10000,'plan_quota','priced');
      INSERT INTO decision_call_reservations(id,org_id,space_id,status,max_credits,created_at) VALUES
        ('decision-hold','org-a','space-a','uncertain',2,'2026-12-09T14:30:00.000Z'),
        ('other-decision','org-b','space-a','held',100,'2026-12-09T14:30:00.000Z');
      INSERT INTO workflow_budget_reservations(id,org_id,space_id,status,credits,created_at,expires_at) VALUES
        ('workflow-hold','org-a','space-a','held',3,'2026-12-09T14:30:00.000Z','2026-12-09T16:00:00.000Z'),
        ('workflow-expired','org-a','space-a','held',100,'2026-12-09T14:00:00.000Z','2026-12-09T14:59:59.000Z');
      INSERT INTO managed_service_credit_reservations(id,org_id,space_id,status,credits,created_at,expires_at) VALUES
        ('managed-hold','org-a','space-a','uncertain',4,'2026-12-09T14:30:00.000Z',NULL),
        ('other-space-managed','org-a','space-b','held',100,'2026-12-09T14:30:00.000Z',NULL)`);
    const result = await readUsageWindowSummary(db as never, "org-a", "space-a", PLAN, new Date("2026-12-09T15:00:00.000Z"));
    expect(result.windows.find((row) => row.window === "day")).toMatchObject({
      status: "available", used_micros: 100_000, held_micros: 90_000, limit_micros: 1_000_000,
      resets_at: "2026-12-09T16:00:00.000Z",
    });
  });
});
