import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { loadOpenRouterDayUsage, loadOpenRouterReconciliationAlerts, persistOpenRouterReconciliationReport, reconcileOpenRouterDay, runOpenRouterReconciliationJob } from "./openrouter-reconciliation.js";

describe("OpenRouter daily reconciliation", () => {
  it("alerts with each sampled generation missing from verified receipts", () => {
    const report = reconcileOpenRouterDay({
      usage: [
        { id: "usage-a", provider: "openrouter", payerKind: "platform", providerCostMicros: 100, generationId: "gen-a" },
        { id: "usage-b", provider: "openrouter", payerKind: "platform", providerCostMicros: 200, generationId: "gen-b" },
        { id: "usage-c", provider: "openrouter", payerKind: "platform", providerCostMicros: 300, generationId: "gen-c" },
        { id: "usage-d", provider: "openrouter", payerKind: "platform", providerCostMicros: 400, generationId: "gen-d" },
        { id: "byok", provider: "openrouter", payerKind: "byok", providerCostMicros: 999, generationId: "gen-byok" },
      ],
      activityCostMicros: 1_000,
      verifiedGenerationIds: new Set(["gen-a"]),
      samplePercent: 100,
    });
    expect(report).toEqual({ usageCount: 4, providerCostMicros: 1_000, activityCostMicros: 1_000, mismatchMicros: 0,
      mismatchRate: 0, missingGenerations: ["gen-b", "gen-c", "gen-d"], alert: true });
  });

  it("flags account activity variance above 0.5 percent and rejects invalid inputs", () => {
    const base = { usage: [{ id: "usage-a", provider: "openrouter", payerKind: "platform", providerCostMicros: 100_000,
      generationId: "gen-a" }], verifiedGenerationIds: new Set(["gen-a"]), samplePercent: 100 };
    expect(reconcileOpenRouterDay({ ...base, activityCostMicros: 99_000 }).alert).toBe(true);
    expect(reconcileOpenRouterDay({ ...base, activityCostMicros: 99_900 }).alert).toBe(false);
    expect(() => reconcileOpenRouterDay({ ...base, activityCostMicros: -1 })).toThrow(RangeError);
  });

  it("loads each usage row once and aggregates its durable generation IDs for the UTC window", async () => {
    const migration = readFileSync(join(__dirname, "../../../infra/migrations/0339_openrouter_generation_receipts.sql"), "utf8");
    const db = createFakeD1([migration, `CREATE TABLE usage_events(id TEXT PRIMARY KEY,provider TEXT,payer_kind TEXT,
      provider_cost_micros INTEGER,recorded_at TEXT,trace_id TEXT);`]);
    db.db.exec(`INSERT INTO usage_events(id,provider,payer_kind,provider_cost_micros,recorded_at) VALUES('run-a','openrouter','platform',1000,'2026-12-08T12:00:00.000Z');
      INSERT INTO usage_events(id,provider,payer_kind,provider_cost_micros,recorded_at) VALUES('run-b','openrouter','byok',2000,'2026-12-08T12:00:00.000Z');
      INSERT INTO usage_events(id,provider,payer_kind,provider_cost_micros,recorded_at) VALUES('run-old','openrouter','platform',4000,'2026-12-07T23:00:00.000Z');
      INSERT INTO openrouter_generation_receipts(usage_event_id,generation_id,model_id) VALUES
        ('run-a','gen-alpha','openrouter/example/model'),('run-a','gen-beta','openrouter/example/model');`);
    await expect(loadOpenRouterDayUsage(db, "2026-12-08T00:00:00.000Z", "2026-12-09T00:00:00.000Z"))
      .resolves.toEqual([{ id: "run-a", provider: "openrouter", payerKind: "platform", providerCostMicros: 1000,
        generationIds: ["gen-alpha", "gen-beta"] }]);
  });

  it("orchestrates recorded account and generation fixtures for one UTC day", async () => {
    const calls: string[] = [];
    const report = await runOpenRouterReconciliationJob({ day: "2026-12-08", dependencies: {
      loadUsage: async (start, end) => {
        calls.push(`usage:${start}:${end}`);
        return [{ id: "usage-a", provider: "openrouter", payerKind: "platform", providerCostMicros: 100_000, generationId: "gen-a" },
          { id: "usage-b", provider: "openrouter", payerKind: "platform", providerCostMicros: 10_000, generationId: "gen-b" },
          { id: "usage-byok", provider: "openrouter", payerKind: "byok", providerCostMicros: 50_000, generationId: "gen-byok" }];
      },
      loadActivityCostMicros: async (start, end) => {
        calls.push(`activity:${start}:${end}`);
        return 110_000;
      },
      verifyGenerationIds: async (ids) => {
        calls.push(`generations:${ids.join(",")}`);
        return new Set(["gen-a"]);
      },
    }, samplePercent: 100 });
    expect(report).toMatchObject({ usageCount: 2, providerCostMicros: 110_000, activityCostMicros: 110_000, alert: true });
    expect(report.missingGenerations).toContain("gen-b");
    expect(calls).toContain("usage:2026-12-08T00:00:00.000Z:2026-12-09T00:00:00.000Z");
    expect(calls).toContain("activity:2026-12-08T00:00:00.000Z:2026-12-09T00:00:00.000Z");
    expect(calls.some((call) => call.startsWith("generations:"))).toBe(true);
  });

  it("rejects malformed dates before invoking any fixture dependency", async () => {
    const load = async () => [];
    await expect(runOpenRouterReconciliationJob({ day: "2026-02-30", dependencies: {
      loadUsage: load, loadActivityCostMicros: async () => null, verifyGenerationIds: async () => new Set(),
    } })).rejects.toThrow("openrouter_reconciliation_day_invalid");
  });

  it("persists bounded append-only report receipts and detects changed replays", async () => {
    const migration = readFileSync(join(__dirname, "../../../infra/migrations/0344_openrouter_reconciliation_reports.sql"), "utf8");
    const db = createFakeD1([migration]);
    const report = { usageCount: 4, providerCostMicros: 10_000, activityCostMicros: 10_000, mismatchMicros: 0,
      mismatchRate: 0, missingGenerations: Array.from({ length: 105 }, (_, index) => `gen-${index}`), alert: true };
    await expect(persistOpenRouterReconciliationReport({ db, reportId: "run:2026-12-08", reportDay: "2026-12-08", report,
      createdAt: "2026-12-09T00:00:00.000Z" })).resolves.toEqual({ inserted: true, replayed: false });
    await expect(persistOpenRouterReconciliationReport({ db, reportId: "run:2026-12-08", reportDay: "2026-12-08", report,
      createdAt: "2026-12-10T00:00:00.000Z" })).resolves.toEqual({ inserted: false, replayed: true });
    expect(db.db.prepare("SELECT missing_generation_count,missing_generations_truncated,json_array_length(missing_generations_json) AS retained FROM openrouter_reconciliation_reports").get())
      .toEqual({ missing_generation_count: 105, missing_generations_truncated: 1, retained: 100 });
    await expect(persistOpenRouterReconciliationReport({ db, reportId: "run:2026-12-08", reportDay: "2026-12-08",
      report: { ...report, providerCostMicros: 10_001 } })).rejects.toThrow("openrouter_reconciliation_report_replay_conflict");
    expect(() => db.db.prepare("UPDATE openrouter_reconciliation_reports SET alert=0 WHERE id='run:2026-12-08'").run()).toThrow("append_only");
  });

  it("returns a bounded, read-only alert payload for persisted reports", async () => {
    const migration = readFileSync(join(__dirname, "../../../infra/migrations/0344_openrouter_reconciliation_reports.sql"), "utf8");
    const db = createFakeD1([migration]);
    const report = { usageCount: 1, providerCostMicros: 100_000, activityCostMicros: 90_000, mismatchMicros: 10_000,
      mismatchRate: 0.1, missingGenerations: ["gen-missing"], alert: true };
    await persistOpenRouterReconciliationReport({ db, reportId: "alert-run", reportDay: "2026-12-08", report,
      createdAt: "2026-12-09T00:00:00.000Z" });
    await persistOpenRouterReconciliationReport({ db, reportId: "quiet-run", reportDay: "2026-12-07",
      report: { ...report, activityCostMicros: 100_000, mismatchMicros: 0, mismatchRate: 0, missingGenerations: [], alert: false } });
    await expect(loadOpenRouterReconciliationAlerts({ db, reportDay: "2026-12-08", limit: 1 })).resolves.toEqual([{
      reportId: "alert-run", reportDay: "2026-12-08", usageCount: 1, providerCostMicros: 100_000,
      activityCostMicros: 90_000, mismatchRate: 0.1, missingGenerationCount: 1, missingGenerations: ["gen-missing"],
      missingGenerationsTruncated: false, reasons: ["missing_generations", "account_activity_mismatch"],
      createdAt: "2026-12-09T00:00:00.000Z",
    }]);
    await expect(loadOpenRouterReconciliationAlerts({ db, limit: 101 })).rejects.toThrow("alert_limit_invalid");
  });
});
