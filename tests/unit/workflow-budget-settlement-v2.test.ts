import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import billingWorker from "../../workers/billing/src/index.js";
import { mintInternalToken } from "@naelao/http";

const SECRET = "workflow-budget-v2-secret";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

describe("workflow budget v2 settlement", () => {
  it("retains project, installation and tier scope through one plan quota settlement", async () => {
    const db = createFakeD1([
      `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,recorded_at TEXT NOT NULL,event_hash TEXT UNIQUE,payer_id TEXT,originator_user_id TEXT);`,
      readFileSync(join(__dirname, "../../infra/migrations/0081_workflow_budget_reservations.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0109_usage_events_v2.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0325_usage_events_micro_usd.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0327_usage_events_price_status.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0110_workflow_usage_dimensions.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0180_managed_service_credit_reservations.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0266_extension_installation_workflow_budgets.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0333_workflow_reservation_originator.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0340_credit_wallet_usage_micros.sql"), "utf8"),
      readFileSync(join(__dirname, "../../infra/migrations/0345_usage_quota_daily_rollups.sql"), "utf8"),
    ]);
    const metered: Array<Record<string, unknown>> = [];
    const token = await mintInternalToken(SECRET, "tenant-a");
    const env = { ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, PLATFORM_DB: db,
      QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} },
      BILLING_EVENTS: { async send(event: Record<string, unknown>) { metered.push(event); } } } as never;
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const reserved = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-a", workflow_id: "run-a", space_id: "space-a",
        budget_key: "workflow:vertical_extension:project-a", credits: 9, project_id: "project-a", installation_id: "install-a", runtime_tier: 5,
        expires_at: new Date(Date.now() + 60_000).toISOString() }),
    }), env, ctx);
    expect(reserved.status).toBe(201);
    const identicalReplay = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-a", workflow_id: "run-a", space_id: "space-a",
        budget_key: "workflow:vertical_extension:project-a", credits: 9, project_id: "project-a", installation_id: "install-a", runtime_tier: 5,
        expires_at: new Date(Date.now() + 60_000).toISOString() }),
    }), env, ctx);
    expect(identicalReplay.status).toBe(200);

    const fractional = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "fractional", workflow_id: "fractional", space_id: "space-a", budget_key: "test", credits: 1.5 }),
    }), env, ctx);
    expect(fractional.status).toBe(400);
    const mismatchedIds = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "reservation-x", workflow_id: "run-x", space_id: "space-a", budget_key: "test", credits: 1 }),
    }), env, ctx);
    expect(mismatchedIds.status).toBe(400);

    const concurrentRequests = await Promise.all(["run-race", "run-race"].map((runId) => billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: runId, workflow_id: runId, space_id: "space-a", budget_key: "race", credits: 1,
        expires_at: new Date(Date.now() + 60_000).toISOString() }),
    }), env, ctx)));
    expect(concurrentRequests.map((response) => response.status).sort()).toEqual([200, 201]);
    const mismatchedReplay = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-a", workflow_id: "run-a", space_id: "space-a",
        budget_key: "workflow:vertical_extension:project-b", credits: 9, project_id: "project-b", installation_id: "install-a", runtime_tier: 5,
        expires_at: new Date(Date.now() + 60_000).toISOString() }),
    }), env, ctx);
    expect(mismatchedReplay.status).toBe(409);

    const settled = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/settle", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-a", quantity: 6 }),
    }), env, ctx);
    expect(settled.status).toBe(200);
    expect(db.db.prepare("SELECT schema_version,unit,quantity,cost_credits,charge_micros,payer_id,originator_user_id,project_id,installation_id,run_id,runtime_tier,payer_kind,decision FROM usage_events").get())
      .toEqual({ schema_version: 2, unit: "credits", quantity: 6, cost_credits: null, charge_micros: 60_000, payer_id: "tenant-a", originator_user_id: null, project_id: "project-a",
        installation_id: "install-a", run_id: "run-a", runtime_tier: 5, payer_kind: "plan_quota", decision: "charged" });
    expect(metered).toHaveLength(1);
    expect(db.db.prepare("SELECT id,payer_id,originator_user_id FROM usage_events WHERE run_id='run-a'").get()).toEqual({ id: "workflow-run:tenant-a:run-a", payer_id: "tenant-a", originator_user_id: null });
    expect(metered[0]).toMatchObject({ event_id: "workflow-run:tenant-a:run-a", payer_id: "tenant-a", schema_version: 2, unit: "credits", project_id: "project-a", installation_id: "install-a", runtime_tier: 5 });

    await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-release", workflow_id: "run-release", space_id: "space-a", budget_key: "release", credits: 2,
        expires_at: new Date(Date.now() + 60_000).toISOString() }),
    }), env, ctx);
    await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/release", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-release" }),
    }), env, ctx);
    const settleReleased = await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/settle", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-release", quantity: 2 }),
    }), env, ctx);
    expect(await settleReleased.json()).toMatchObject({ settled: false });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='run-release'").get()).toEqual({ count: 0 });
    // MS-16: a settle quantity that includes priced resource credits is still capped at the hold,
    // and a replayed settle never writes a second usage row.
    await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/reserve", {
      method: "POST", headers, body: JSON.stringify({ reservation_id: "run-priced", workflow_id: "run-priced", space_id: "space-a", budget_key: "priced", credits: 3,
        expires_at: new Date(Date.now() + 60_000).toISOString() }),
    }), env, ctx);
    for (let attempt = 0; attempt < 2; attempt++) {
      await billingWorker.fetch(new Request("https://billing.naelao.com/internal/workflows/budget/settle", {
        method: "POST", headers, body: JSON.stringify({ reservation_id: "run-priced", quantity: 10 }),
      }), env, ctx);
    }
    expect(db.db.prepare("SELECT COUNT(*) AS count, SUM(charge_micros) AS charge_micros FROM usage_events WHERE run_id='run-priced'").get()).toEqual({ count: 1, charge_micros: 30_000 });
    db.db.close();
  });
});
