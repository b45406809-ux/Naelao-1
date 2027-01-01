import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "org-clock-fixture";
const secret = "decision-clock-fixture-secret";
const now = new Date("2026-12-08T12:00:00.000Z");

function harness() {
  return createFakeD1([
    readFileSync(join(__dirname, "../../../infra/migrations/0336_billing_shadow_decisions.sql"), "utf8"),
    `CREATE TABLE orgs(id TEXT PRIMARY KEY,plan_tier TEXT,allow_quota_overage INTEGER DEFAULT 0)`,
    `INSERT INTO orgs(id,plan_tier,allow_quota_overage) VALUES('${tenant}','free',0)`,
    `CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL)`,
    `INSERT INTO spaces(id,tenant_id) VALUES('space-fixture','${tenant}')`,
    `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL,
      recorded_at TEXT NOT NULL,event_hash TEXT UNIQUE,schema_version INTEGER NOT NULL DEFAULT 2,payer_kind TEXT NOT NULL DEFAULT 'plan_quota',payer_id TEXT)`,
    readFileSync(join(__dirname, "../../../infra/migrations/0098_llm_token_reservations.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0152_decision_call_reservations.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0153_decision_provider_usage_receipts.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0331_decision_reservation_payer_attribution.sql"), "utf8"),
    readFileSync(join(__dirname, "../../../infra/migrations/0345_usage_quota_daily_rollups.sql"), "utf8"),
  ]);
}

describe("D10.4 Decision price snapshot freshness", () => {
  it("admits the 15-minute boundary and refuses older or future snapshots before holding quota", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    try {
      const db = harness();
      const token = await mintInternalToken(secret, tenant);
      const env = { ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: db,
        QUOTA_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined } } as never;
      const reserve = (id: string, priceSnapshot: string) => worker.fetch!(new Request("https://billing.test/internal/decisions/reservations/reserve", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": token },
        body: JSON.stringify({ reservation_id: id, run_id: id, space_id: "space-fixture", model_id: "openrouter/vendor/model",
          price_snapshot: priceSnapshot, input_usd_per_token: 0.000001, output_usd_per_token: 0.000001, max_tokens: 100, max_credits: 5 }),
      }), env, {} as never);

      const boundary = await reserve("fresh-boundary", new Date(now.getTime() - 15 * 60_000).toISOString());
      expect(boundary.status).toBe(201);
      expect((await boundary.json() as { reserved: boolean }).reserved).toBe(true);

      for (const [id, snapshot] of [
        ["stale", new Date(now.getTime() - 15 * 60_000 - 1).toISOString()],
        ["future", new Date(now.getTime() + 1).toISOString()],
      ] as const) {
        const denied = await reserve(id, snapshot);
        expect(denied.status).toBe(400);
        await expect(denied.json()).resolves.toMatchObject({ error_code: "bad_request" });
      }

      expect(await db.prepare("SELECT id,status FROM decision_call_reservations ORDER BY id").all()).toMatchObject({
        results: [{ id: "fresh-boundary", status: "held" }],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
