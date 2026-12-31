import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1, type FakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";
import { OPENROUTER_RECONCILIATION_CRON, reconciliationDayForFiring, runOpenRouterReconciliationSchedule } from "./openrouter-reconciliation-schedule.js";
import { loadOpenRouterReconciliationAlerts } from "./openrouter-reconciliation.js";

// D10.8.14 T1-5: the daily OpenRouter reconciliation runs from the billing scheduled() cron with a
// fake clock, persists an append-only report for the UTC day that just ended, and alerts on drift.

const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");
const DAILY = Date.parse("2026-12-16T00:00:00.000Z");

function freshDb(): FakeD1 {
  return createFakeD1([
    "CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT,event_type TEXT,quantity INTEGER DEFAULT 0,recorded_at TEXT NOT NULL,provider TEXT,payer_kind TEXT,provider_cost_micros INTEGER)",
    migration("0339_openrouter_generation_receipts.sql"),
    migration("0344_openrouter_reconciliation_reports.sql"),
  ]);
}

/** Platform-paid OpenRouter usage on 2026-12-15; `withReceipt` links a persisted generation id. */
function seedDay(db: FakeD1, count: number, withReceipt: boolean): void {
  for (let index = 0; index < count; index++) {
    const id = `usage-${index}`;
    db.prepare("INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at,provider,payer_kind,provider_cost_micros) VALUES(?,?,?,?,?,?,?,?)")
      .bind(id, "org-a", "llm_tokens", 1, "2026-12-15T10:00:00.000Z", "openrouter", "platform", 1000).run();
    if (withReceipt) {
      db.prepare("INSERT INTO openrouter_generation_receipts(usage_event_id,generation_id,model_id,created_at) VALUES(?,?,?,?)")
        .bind(id, `gen-${String(index).padStart(6, "0")}`, "z-ai/glm-5.3-flash", "2026-12-15T10:00:00.000Z").run();
    }
  }
}

function reportRows(db: FakeD1): Array<{ id: string; report_day: string; alert: number }> {
  return db.db.prepare("SELECT id,report_day,alert FROM openrouter_reconciliation_reports ORDER BY id").all() as never;
}

async function fireCron(db: FakeD1, cron: string, scheduledTime: number): Promise<void> {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } };
  const worker = billing as unknown as { scheduled: (event: unknown, env: unknown, ctx: unknown) => void };
  worker.scheduled({ cron, scheduledTime }, { PLATFORM_DB: db, CREDIT_WALLET_ENABLED: "false" }, ctx);
  await Promise.allSettled(pending);
}

describe("D10.8.14 OpenRouter daily reconciliation cron", () => {
  it("T1-5: the daily scheduled() firing persists the previous UTC day's report and alerts on missing generations", async () => {
    const db = freshDb();
    seedDay(db, 2_000, false);
    await fireCron(db, OPENROUTER_RECONCILIATION_CRON, DAILY);
    expect(reportRows(db)).toEqual([{ id: "openrouter-reconciliation:2026-12-15", report_day: "2026-12-15", alert: 1 }]);
    const alerts = await loadOpenRouterReconciliationAlerts({ db: db as unknown as D1Database, reportDay: "2026-12-15" });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ reportDay: "2026-12-15", reasons: ["missing_generations"] });
  });

  it("a clean day with a receipt for every usage row persists a non-alerting report", async () => {
    const db = freshDb();
    seedDay(db, 2_000, true);
    await fireCron(db, OPENROUTER_RECONCILIATION_CRON, DAILY);
    expect(reportRows(db)).toEqual([{ id: "openrouter-reconciliation:2026-12-15", report_day: "2026-12-15", alert: 0 }]);
  });

  it("other crons never reconcile", async () => {
    const db = freshDb();
    seedDay(db, 2_000, false);
    await fireCron(db, "*/5 * * * *", DAILY);
    await fireCron(db, "15 * * * *", DAILY);
    expect(reportRows(db)).toEqual([]);
  });

  it("fake clock: a firing reconciles the UTC day that just ended, and a retry of the same firing replays", async () => {
    expect(reconciliationDayForFiring(Date.parse("2026-12-16T00:00:00.000Z"))).toBe("2026-12-15");
    expect(reconciliationDayForFiring(Date.parse("2026-12-16T23:59:59.999Z"))).toBe("2026-12-15");
    expect(reconciliationDayForFiring(Date.parse("2027-03-01T00:00:00.000Z"))).toBe("2027-02-28");
    const db = freshDb();
    const input = { db: db as unknown as D1Database, cron: OPENROUTER_RECONCILIATION_CRON, scheduledTime: DAILY };
    const first = await runOpenRouterReconciliationSchedule(input);
    expect(first).toMatchObject({ day: "2026-12-15", inserted: true, replayed: false });
    const retry = await runOpenRouterReconciliationSchedule(input);
    expect(retry).toMatchObject({ day: "2026-12-15", inserted: false, replayed: true });
    expect(reportRows(db)).toHaveLength(1);
    expect(await runOpenRouterReconciliationSchedule({ ...input, cron: "*/5 * * * *" })).toBeNull();
  });
});
