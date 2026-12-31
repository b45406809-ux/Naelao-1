import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mintInternalToken } from "@naelao/http";
import { getPlanLimits } from "../../../packages/entitlements/src/index.js";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing from "./index.js";
import { PLAN_LIMITS, sttReservationAdmission, type QuotaLimits } from "./quota.js";

const SECRET = "test-secret";
const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");
const USAGE_EVENTS = `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  event_hash TEXT,schema_version INTEGER NOT NULL DEFAULT 1,unit TEXT,rate_card_version TEXT,cost_credits INTEGER,project_id TEXT,run_id TEXT,provider TEXT,model_id TEXT,payer_kind TEXT,decision TEXT,metadata_json TEXT,
  charge_micros INTEGER,provider_cost_micros INTEGER,price_status TEXT)`;

function makeDb(plan: string, allowOverage = 0) {
  const d1 = createFakeD1([USAGE_EVENTS, migration("0098_llm_token_reservations.sql"), migration("0281_scheduled_service_billing_attribution.sql"), migration("0315_group_llm_billing_attribution.sql"), migration("0328_llm_token_reservations_max_charge_micros.sql"), migration("0329_llm_token_reservations_project_attribution.sql"), migration("0330_llm_reservations_payer_attribution.sql"), migration("0340_credit_wallet_usage_micros.sql"),
    "CREATE TABLE subscriptions(org_id TEXT PRIMARY KEY, plan_tier TEXT)", "CREATE TABLE orgs(id TEXT PRIMARY KEY, plan_tier TEXT, allow_quota_overage INTEGER NOT NULL DEFAULT 0)"]);
  d1.db.exec(`INSERT INTO subscriptions VALUES('org-a','${plan}'); INSERT INTO orgs VALUES('org-a','${plan}',${allowOverage})`);
  return d1;
}
async function call(db: ReturnType<typeof makeDb>, path: string, body?: unknown, tenant = "org-a") {
  const env = { PLATFORM_DB: db, PLATFORM_SECRET: SECRET, QUOTA_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} }, BILLING_EVENTS: { send: async () => {} } };
  const response = await billing.fetch(new Request(`http://billing${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-internal-token": await mintInternalToken(SECRET, tenant) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env as never, { waitUntil() {} } as never);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
const seed = (db: ReturnType<typeof makeDb>, seconds: number, recordedAt: string, id = `u${Math.random()}`) =>
  db.db.exec(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,schema_version) VALUES('${id}','org-a','s','stt_seconds',${seconds},${recordedAt},2)`);

describe("dictation caps per plan", () => {
  it("entitlements and billing PLAN_LIMITS agree on every tier, and hour < day < week", () => {
    for (const tier of ["free", "growth", "business", "enterprise"] as const) {
      const e = getPlanLimits(tier), b = PLAN_LIMITS[tier]!;
      expect([b.maxSttSecondsPerHour, b.maxSttSecondsPerDay, b.maxSttSecondsPerWeek]).toEqual([e.stt_seconds_per_hour, e.stt_seconds_per_day, e.stt_seconds_per_week]);
      expect(e.stt_seconds_per_hour).toBeLessThan(e.stt_seconds_per_day);
      expect(e.stt_seconds_per_day).toBeLessThan(e.stt_seconds_per_week);
    }
    expect(PLAN_LIMITS.free!.maxSttSecondsPerHour).toBeLessThan(PLAN_LIMITS.growth!.maxSttSecondsPerHour);
    expect(PLAN_LIMITS.business!.maxSttSecondsPerWeek).toBeLessThan(PLAN_LIMITS.enterprise!.maxSttSecondsPerWeek);
  });

  const limits: QuotaLimits = { ...PLAN_LIMITS.free!, maxSttSecondsPerHour: 60, maxSttSecondsPerDay: 200, maxSttSecondsPerWeek: 400 };
  const admits = (db: ReturnType<typeof makeDb>, seconds: number, overage = false) => {
    const a = sttReservationAdmission("org-a", seconds, limits, overage);
    return db.db.prepare(`SELECT 1 AS ok WHERE ${a.predicate}`).get(...(a.bindings as never[])) !== undefined;
  };
  it("hour window: rolling 60 minutes", () => {
    const db = makeDb("free");
    seed(db, 50, "datetime('now','-30 minutes')");
    expect(admits(db, 10)).toBe(true);
    expect(admits(db, 11)).toBe(false);
    const older = makeDb("free");
    seed(older, 50, "datetime('now','-90 minutes')");
    expect(admits(older, 60)).toBe(true);
  });
  it("day window: since 00:00 UTC", () => {
    const db = makeDb("free");
    seed(db, 55, "datetime('now','start of day','+1 minute')", "a"); seed(db, 55, "datetime('now','start of day','+2 minutes')", "b");
    // Each is outside the hour only when the test runs more than an hour after midnight; assert via the day cap directly.
    const dayOnly: QuotaLimits = { ...limits, maxSttSecondsPerHour: 10_000, maxSttSecondsPerDay: 120 };
    const a = sttReservationAdmission("org-a", 11, dayOnly, false);
    expect(db.db.prepare(`SELECT 1 AS ok WHERE ${a.predicate}`).get(...(a.bindings as never[]))).toBeUndefined();
    const b = sttReservationAdmission("org-a", 10, dayOnly, false);
    expect(db.db.prepare(`SELECT 1 AS ok WHERE ${b.predicate}`).get(...(b.bindings as never[]))).toBeDefined();
  });
  it("week window: rolling 7 days", () => {
    const db = makeDb("free");
    seed(db, 195, "datetime('now','-3 days')", "w1"); seed(db, 195, "datetime('now','-6 days')", "w2");
    const weekOnly: QuotaLimits = { ...limits, maxSttSecondsPerHour: 10_000, maxSttSecondsPerDay: 10_000, maxSttSecondsPerWeek: 400 };
    const deny = sttReservationAdmission("org-a", 11, weekOnly, false);
    expect(db.db.prepare(`SELECT 1 AS ok WHERE ${deny.predicate}`).get(...(deny.bindings as never[]))).toBeUndefined();
    const ok = sttReservationAdmission("org-a", 10, weekOnly, false);
    expect(db.db.prepare(`SELECT 1 AS ok WHERE ${ok.predicate}`).get(...(ok.bindings as never[]))).toBeDefined();
    seed(db, 195, "datetime('now','-8 days')", "w3");
    expect(db.db.prepare(`SELECT 1 AS ok WHERE ${ok.predicate}`).get(...(ok.bindings as never[]))).toBeDefined();
  });
  it("live holds count, expired holds and other orgs do not, overage skips the gate", () => {
    const db = makeDb("free");
    db.db.exec(`INSERT INTO llm_token_reservations(id,org_id,space_id,run_id,estimated_tokens,status,expires_at) VALUES('stt:h','org-a','s','stt:h',50,'held',datetime('now','+10 minutes'))`);
    expect(admits(db, 11)).toBe(false);
    db.db.exec(`UPDATE llm_token_reservations SET expires_at=datetime('now','-1 minutes')`);
    expect(admits(db, 60)).toBe(true);
    db.db.exec(`INSERT INTO usage_events(id,org_id,event_type,quantity,schema_version) VALUES('o','org-b','stt_seconds',9999,2)`);
    expect(admits(db, 60)).toBe(true);
    seed(db, 60, "datetime('now')");
    expect(admits(db, 1)).toBe(false);
    expect(admits(db, 1, true)).toBe(true);
  });
});

describe("billing STT routes", () => {
  it("reserve -> settle writes an stt_seconds usage event with credits and is idempotent", async () => {
    const db = makeDb("growth");
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:r1", space_id: "space-1", project_id: "bot-1", chat_id: "chat-1", originator_user_id: "user-a",
      service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-1", seconds: 12 })).status).toBe(201);
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:r1", space_id: "space-1", project_id: "bot-1", chat_id: "chat-1", originator_user_id: "user-a",
      service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-1", seconds: 12 })).body.deduplicated).toBe(true);
    const settled = await call(db, "/internal/usage/stt/settle", { run_id: "stt:r1", seconds: 3.4, model_id: "x-ai/grok-stt-2.0", cost_credits: 1, cost_usd: 0.0000944, price_source: "provider_usage", generation_id: "gen-1" });
    expect(settled.body).toMatchObject({ settled: true, seconds: 4, provider_cost_micros: 95, charge_micros: 109 });
    const row = db.db.prepare("SELECT event_type,quantity,unit,cost_credits,provider_cost_micros,charge_micros,rate_card_version,provider,model_id,payer_kind,project_id,chat_id,payer_id,originator_user_id,service_identity_id,service_authorization_revision FROM usage_events").get() as Record<string, unknown>;
    expect(row).toEqual({ event_type: "stt_seconds", quantity: 4, unit: "seconds", cost_credits: null, provider_cost_micros: 95, charge_micros: 109,
      rate_card_version: "naelao-rate-ebe44805abb76ef8fc391a03f52237ccb642fe307c0cd8f8373d28986a358869", provider: "x-ai", model_id: "x-ai/grok-stt-2.0", payer_kind: "plan_quota",
      project_id: "bot-1", chat_id: "chat-1", payer_id: "org-a", originator_user_id: "user-a", service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-1" });
    expect(db.db.prepare("SELECT usage_event_id,payer_id,charge_micros,provider_cost_micros FROM credit_wallet_usage_ledger").get())
      .toEqual({ usage_event_id: "stt-run:stt:r1", payer_id: "org-a", charge_micros: 109, provider_cost_micros: 95 });
    expect((await call(db, "/internal/usage/stt/settle", { run_id: "stt:r1", seconds: 3.4, model_id: "x-ai/grok-stt-2.0", cost_credits: 1 })).body.deduplicated).toBe(true);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM usage_events").get()).toEqual({ n: 1 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_wallet_usage_ledger").get()).toEqual({ n: 1 });
    const summary = await call(db, "/internal/usage/stt/summary");
    expect(summary.body).toMatchObject({ plan_tier: "growth", overage: false });
    expect((summary.body.usage as Array<{ window: string; used: number; limit: number }>).find((row) => row.window === "hour")).toMatchObject({ used: 4, limit: 1800 });
  });

  it("keeps model-estimated STT price out of the wallet usage journal", async () => {
    const db = makeDb("growth");
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:estimate", space_id: "space-1", seconds: 12 })).status).toBe(201);
    const settled = await call(db, "/internal/usage/stt/settle", { run_id: "stt:estimate", seconds: 5,
      model_id: "x-ai/grok-stt-2.0", cost_credits: 0, cost_usd: 0.001, price_source: "model_estimate" });
    expect(settled.body).toMatchObject({ settled: true, charge_micros: 1_150 });
    expect(db.db.prepare("SELECT price_status FROM usage_events WHERE id='stt-run:stt:estimate'").get()).toEqual({ price_status: "estimated" });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM credit_wallet_usage_ledger").get()).toEqual({ count: 0 });
  });

  it("settles from USD alone, with no legacy credit field, and writes micros only", async () => {
    const db = makeDb("growth");
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:usd", space_id: "space-1", seconds: 12 })).status).toBe(201);
    const settled = await call(db, "/internal/usage/stt/settle", { run_id: "stt:usd", seconds: 2, model_id: "x-ai/grok-stt-2.0",
      cost_usd: 0.00001, price_source: "provider_usage" });
    expect(settled.status).toBe(200);
    expect(settled.body).toMatchObject({ settled: true });
    expect(db.db.prepare("SELECT cost_credits,charge_micros,provider_cost_micros FROM usage_events WHERE run_id='stt:usd'").get())
      .toEqual({ cost_credits: null, charge_micros: 12, provider_cost_micros: 10 }); // spec D10.M1.1 T0-1: ceil(c x 1e6 x 1.15) = ceil(11.5)
  });
  it("still rejects a settle with neither USD nor credits, and a negative credit", async () => {
    const db = makeDb("growth");
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:bad", space_id: "space-1", seconds: 12 })).status).toBe(201);
    expect((await call(db, "/internal/usage/stt/settle", { run_id: "stt:bad", seconds: 2, model_id: "x-ai/grok-stt-2.0" })).status).toBe(400);
    expect((await call(db, "/internal/usage/stt/settle", { run_id: "stt:bad", seconds: 2, model_id: "x-ai/grok-stt-2.0", cost_credits: -1 })).status).toBe(400);
  });
  it("converts compatibility credit input to canonical micros", async () => {
    const db = makeDb("growth");
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:legacy", space_id: "space-1", seconds: 12 })).status).toBe(201);
    const settled = await call(db, "/internal/usage/stt/settle", { run_id: "stt:legacy", seconds: 2, model_id: "x-ai/grok-stt-2.0", cost_credits: 2 });
    expect(settled.body).toMatchObject({ settled: true, charge_micros: 20_000 });
    expect(settled.body).not.toHaveProperty("cost_credits");
    expect(db.db.prepare("SELECT cost_credits,provider_cost_micros,charge_micros,price_status FROM usage_events").get())
      .toEqual({ cost_credits: null, provider_cost_micros: null, charge_micros: 20_000, price_status: "priced" });
  });

  it("returns 402 stt_quota_exceeded with the breached window, and release frees the hold", async () => {
    const db = makeDb("free");
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:a", space_id: "s", seconds: 290 })).status).toBe(201);
    const denied = await call(db, "/internal/usage/stt/reserve", { run_id: "stt:b", space_id: "s", seconds: 20 });
    expect(denied.status).toBe(402);
    expect(denied.body).toMatchObject({ error_code: "stt_quota_exceeded", window: "hour", limit_seconds: 300, plan_tier: "free" });
    expect((await call(db, "/internal/usage/stt/release", { run_id: "stt:a" })).body.released).toBe(true);
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:b", space_id: "s", seconds: 20 })).status).toBe(201);
  });

  it("honours allow_quota_overage and rejects malformed or cross-tenant requests", async () => {
    const db = makeDb("free", 1);
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:big", space_id: "s", seconds: 3000 })).status).toBe(201);
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "bad id", space_id: "s", seconds: 3 })).status).toBe(400);
    expect((await call(db, "/internal/usage/stt/reserve", { run_id: "stt:x", space_id: "s", seconds: 0 })).status).toBe(400);
    expect((await call(db, "/internal/usage/stt/settle", { run_id: "stt:nope", seconds: 1, model_id: "m/x", cost_credits: 0 })).status).toBe(409);
    const other = await call(db, "/internal/usage/stt/settle", { run_id: "stt:big", seconds: 1, model_id: "m/x", cost_credits: 0 }, "org-b");
    expect(other.status).toBe(409);
  });
});
