import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mintInternalToken } from "@naelao/http";
import { RATE_CARD_VERSION } from "@naelao/billing-core";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import billing, { expireLlmTokenReservations } from "./index.js";

const SECRET = "test-secret";
const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");
const USAGE_EVENTS = `CREATE TABLE usage_events(trace_id TEXT,id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  event_hash TEXT UNIQUE,schema_version INTEGER NOT NULL DEFAULT 1,unit TEXT,rate_card_version TEXT,cost_credits INTEGER,project_id TEXT,run_id TEXT,provider TEXT,model_id TEXT,payer_kind TEXT,decision TEXT,metadata_json TEXT,
  service_identity_id TEXT,service_authorization_revision TEXT,installation_id TEXT,connector_provider TEXT,runtime_tier INTEGER,subject_hash TEXT,seed_batch_id TEXT,
  charge_micros INTEGER,provider_cost_micros INTEGER,price_status TEXT)`;

function makeDb() {
  const d1 = createFakeD1([USAGE_EVENTS, migration("0334_usage_events_quota_window_index.sql"), migration("0335_credit_ledger.sql"), migration("0336_billing_shadow_decisions.sql"), migration("0337_credit_ledger_draw_reservations.sql"), migration("0339_openrouter_generation_receipts.sql"), migration("0340_credit_wallet_usage_micros.sql"), migration("0098_llm_token_reservations.sql"), migration("0328_llm_token_reservations_max_charge_micros.sql"), migration("0329_llm_token_reservations_project_attribution.sql"), migration("0312_usage_events_token_split.sql"), migration("0152_decision_call_reservations.sql"), migration("0345_usage_quota_daily_rollups.sql"),
    "ALTER TABLE llm_token_reservations ADD COLUMN service_identity_id TEXT", "ALTER TABLE llm_token_reservations ADD COLUMN service_authorization_revision TEXT",
    migration("0315_group_llm_billing_attribution.sql"), migration("0330_llm_reservations_payer_attribution.sql"), migration("0343_llm_usage_chain_attribution.sql"), migration("0390_reservation_hold_micros.sql"),
    "CREATE TABLE subscriptions(org_id TEXT PRIMARY KEY, plan_tier TEXT)", "CREATE TABLE orgs(id TEXT PRIMARY KEY, plan_tier TEXT, allow_quota_overage INTEGER NOT NULL DEFAULT 0)"]);
  d1.db.exec("INSERT INTO subscriptions VALUES('org-a','free'); INSERT INTO orgs VALUES('org-a','free',0)");
  return d1;
}
async function post(db: ReturnType<typeof makeDb>, path: string, body: unknown, events?: Record<string, unknown>[]) {
  const env = { PLATFORM_DB: db, PLATFORM_SECRET: SECRET, QUOTA_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} },
    BILLING_EVENTS: { send: async (message: Record<string, unknown>) => { events?.push(message); } } };
  const response = await billing.fetch(new Request(`http://billing${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": await mintInternalToken(SECRET, "org-a") },
    body: JSON.stringify(body),
  }), env as never, { waitUntil() {} } as never);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
const held = (db: ReturnType<typeof makeDb>) => (db.db.prepare("SELECT estimated_tokens FROM llm_token_reservations WHERE id='r:1'").get() as { estimated_tokens: number }).estimated_tokens;

describe("llm reservation trim", () => {
  it("persists the legacy-equivalent known fallback as canonical micros once", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "fallback:1", run_id: "fallback-run", space_id: "s", estimated_tokens: 10, max_charge_micros: 100_000,
    });
    const settle = { run_id: "fallback-run", actual_tokens: 7, model_id: "openrouter/example/model", charge_micros: 70_000 };
    const first = await post(db, "/internal/usage/llm-tokens/reservations/settle", settle);
    const replay = await post(db, "/internal/usage/llm-tokens/reservations/settle", settle);
    expect(first.body).toMatchObject({ settled: true, charge_micros: 70_000 });
    expect(replay.body).toMatchObject({ settled: true, deduplicated: true });
    expect(db.db.prepare("SELECT cost_credits,charge_micros,price_status FROM usage_events WHERE run_id='fallback-run'").get())
      .toEqual({ cost_credits: null, charge_micros: 70_000, price_status: "priced" });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='fallback-run'").get()).toEqual({ count: 1 });
  });

  it("persists the default rate-card hash and exact micro charge once on replay", async () => {
    const db = makeDb();
    const body = { schema_version: 2, event_type: "project_llm_tokens", quantity: 7, unit: "tokens",
      idempotency_key: "rate-card-run:llm", space_id: "s", project_id: "project-rate", run_id: "rate-card-run",
      charge_micros: 12_345, provider_cost_micros: 10_000, payer_kind: "platform", decision: "charged" };
    expect((await post(db, "/billing/usage", body)).status).toBe(201);
    expect((await post(db, "/billing/usage", body)).body).toMatchObject({ recorded: false, deduplicated: true });
    expect(db.db.prepare("SELECT rate_card_version,cost_credits,charge_micros,provider_cost_micros,quantity,unit FROM usage_events WHERE run_id='rate-card-run'").get())
      .toEqual({ rate_card_version: RATE_CARD_VERSION, cost_credits: null, charge_micros: 12_345,
        provider_cost_micros: 10_000, quantity: 7, unit: "tokens" });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='rate-card-run'").get()).toEqual({ count: 1 });
  });

  // Spec D10.M2.1 T0-9 / T0-10: one idempotency key sent ten times at once is one row and one charge,
  // and an org_id in the body never moves the row to another tenant.
  it("records ten concurrent posts of one idempotency key as a single row under the header tenant", async () => {
    const db = makeDb();
    const events: Record<string, unknown>[] = [];
    const body = { schema_version: 2, event_type: "project_llm_tokens", quantity: 5, unit: "tokens",
      idempotency_key: "concurrent-run:llm", space_id: "s", project_id: "project-c", run_id: "concurrent-run",
      charge_micros: 1_000, payer_kind: "platform", decision: "charged", org_id: "org-victim" };
    const results = await Promise.all(Array.from({ length: 10 }, () => post(db, "/billing/usage", body, events)));
    expect(results.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.recorded === true)).toHaveLength(1);
    expect(db.db.prepare("SELECT org_id, charge_micros FROM usage_events WHERE run_id='concurrent-run'").all())
      .toEqual([{ org_id: "org-a", charge_micros: 1_000 }]);
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE org_id='org-victim'").get()).toEqual({ count: 0 });
  });

  it("keeps plan-credit window evaluation non-blocking and internal to the tenant Space", async () => {
    const db = makeDb();
    db.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,charge_micros,payer_kind)
      VALUES('shadow-usage','org-a','s','llm_tokens',1,datetime('now'),20000,'plan_quota')`).run();
    const tasks: Promise<unknown>[] = [];
    let requestedPath = "";
    let requestedTenant = "";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await billing.fetch(new Request("http://billing/internal/usage/llm-tokens/reservations/reserve", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": "org-a",
          "x-naelao-internal-token": await mintInternalToken(SECRET, "org-a") },
        body: JSON.stringify({ reservation_id: "shadow:1", run_id: "shadow-run", space_id: "s", estimated_tokens: 100, max_charge_micros: 5000 }),
      }), {
        PLATFORM_DB: db, PLATFORM_SECRET: SECRET,
        QUOTA_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} },
        BILLING_EVENTS: { send: async () => {} },
        SPACES_WORKER: { fetch: async (request: Request) => {
          requestedPath = new URL(request.url).pathname;
          requestedTenant = request.headers.get("x-naelao-tenant-id") ?? "";
          return Response.json({ plan: { cycle_start: "2020-01-01T00:00:00.000Z", cycle_end: "2030-01-01T00:00:00.000Z",
            included_credits: 100, window_credits: { per5h: 1, perDay: 1, perWeek: 1 } } });
        } } as never,
      } as never, { waitUntil: (task: Promise<unknown>) => { tasks.push(task); } } as never);
      expect(response.status).toBe(201);
      expect(tasks).toHaveLength(1);
      await Promise.all(tasks);
      expect(requestedPath).toBe("/spaces/s/plan");
      expect(requestedTenant).toBe("org-a");
      expect(warn.mock.calls.some(([line]) => String(line).includes('"event":"plan_credit_window_shadow"'))).toBe(true);
      expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='shadow:1'").get()).toEqual({ status: "held" });
      expect(db.db.prepare("SELECT reservation_id,run_id,would_refuse FROM billing_shadow_decisions").get())
        .toEqual({ reservation_id: "shadow:1", run_id: "shadow-run", would_refuse: 1 });
      expect(db.db.prepare("SELECT entry_type,delta_credits,source_kind,expires_at FROM credit_ledger WHERE payer_id='org-a'").get())
        .toEqual({ entry_type: "grant", delta_credits: 100, source_kind: "plan", expires_at: "2030-01-01T00:00:00.000Z" });
    } finally { warn.mockRestore(); }
  });

  it("releases a single plan hold when a composed Project cap refuses that provider call", async () => {
    const db = makeDb();
    for (const [id, runId] of [["composed:1", "composed-run"], ["composed:2", "composed-run"]]) {
      expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
        reservation_id: id, run_id: runId, space_id: "s", estimated_tokens: 100,
      })).status).toBe(201);
    }
    expect(await post(db, "/internal/usage/llm-tokens/reservations/release", { reservation_id: "composed:2" }))
      .toMatchObject({ status: 200, body: { released: true } });
    expect(db.db.prepare("SELECT id,status FROM llm_token_reservations WHERE run_id='composed-run' ORDER BY id").all())
      .toEqual([{ id: "composed:1", status: "held" }, { id: "composed:2", status: "released" }]);
  });

  it("indexes the tenant, meter kind and time range used by token quota admission", () => {
    const db = makeDb();
    const plan = db.db.prepare(`EXPLAIN QUERY PLAN SELECT SUM(quantity) FROM usage_events
      WHERE org_id=? AND event_type IN ('llm_tokens','decision_tokens') AND recorded_at>=datetime('now','start of day')
        AND (schema_version<2 OR payer_kind='plan_quota')`).all("org-a") as Array<{ detail: string }>;
    expect(plan.some(row => row.detail.includes("idx_usage_org_event_window"))).toBe(true);
  });
  it("lowers a held call to its actual tokens, never raises it, and frees quota for the next call", async () => {
    const db = makeDb();
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "r:1", run_id: "r", space_id: "s", estimated_tokens: 4_900_000 })).status).toBe(201);
    // The free day cap (2.5M) is now nearly all held, so a second large call is refused...
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "r:2", run_id: "r", space_id: "s", estimated_tokens: 200_000 })).status).toBe(402);
    // ...until the first call reports what it really used.
    expect((await post(db, "/internal/usage/llm-tokens/reservations/trim", { reservation_id: "r:1", actual_tokens: 15_000 })).body).toEqual({ trimmed: true });
    expect(held(db)).toBe(15_000);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/trim", { reservation_id: "r:1", actual_tokens: 50_000 })).body).toEqual({ trimmed: false });
    expect(held(db)).toBe(15_000);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "r:2", run_id: "r", space_id: "s", estimated_tokens: 200_000 })).status).toBe(201);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/trim", { reservation_id: "r:1", actual_tokens: -1 })).status).toBe(400);
  });

  it("admits 1,000 concurrent reservations only within the daily limit and returns structured denial details", async () => {
    const db = makeDb();
    const results = await Promise.all(Array.from({ length: 1_000 }, (_, i) => post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: `parallel:${i}`, run_id: `parallel-run:${i}`, space_id: "s", estimated_tokens: 5_000,
    })));
    expect(results.filter(result => result.status === 201)).toHaveLength(1_000);
    expect(db.db.prepare("SELECT SUM(estimated_tokens) AS held FROM llm_token_reservations WHERE status='held'").get()).toEqual({ held: 5_000_000 });
    const denied = await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "parallel:over", run_id: "parallel-run:over", space_id: "s", estimated_tokens: 1, max_charge_micros: 1500,
    });
    expect(denied.status).toBe(402);
    expect(denied.body).toMatchObject({ error_code: "quota_exceeded", window: "day", used: 5_000_000, limit: 5_000_000, price_estimate: 1500 });
    expect(Date.parse(String(denied.body.resets_at))).toBeGreaterThan(Date.now());
  });

  it("rejects reuse of a reservation ID with a different token estimate", async () => {
    const db = makeDb();
    const original = { reservation_id: "identity:1", run_id: "identity", space_id: "s", estimated_tokens: 100 };
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", original)).status).toBe(201);
    expect(await post(db, "/internal/usage/llm-tokens/reservations/reserve", { ...original, estimated_tokens: 101 }))
      .toMatchObject({ status: 409, body: { error_code: "reservation_id_conflict" } });
  });

  it("does not trim a reservation after the run has settled", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "r:1", run_id: "r", space_id: "s", estimated_tokens: 500 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "r", actual_tokens: 100, model_id: "openrouter/example/model", cost_credits: 1,
    })).status).toBe(200);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/trim", { reservation_id: "r:1", actual_tokens: 50 })).body).toEqual({ trimmed: false });
    expect(db.db.prepare("SELECT status,estimated_tokens FROM llm_token_reservations WHERE id='r:1'").get())
      .toEqual({ status: "settled", estimated_tokens: 500 });
  });

  it("records a late provider result after release as charged_after_release", async () => {
    const db = makeDb();
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "released:1", run_id: "released", space_id: "s", estimated_tokens: 500,
    })).status).toBe(201);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/release", { run_id: "released" })).body).toMatchObject({ released: true });
    const settled = await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "released", actual_tokens: 37, model_id: "openrouter/example/model", cost_credits: 1,
    });
    expect(settled).toMatchObject({ status: 200, body: { settled: true, actual_tokens: 37 } });
    expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='released:1'").get()).toEqual({ status: "settled" });
    expect(db.db.prepare("SELECT quantity,decision FROM usage_events WHERE run_id='released' AND event_type='llm_tokens'").get())
      .toEqual({ quantity: 37, decision: "charged_after_release" });
  });

  it("settles a released reservation from canonical micros once with attribution and replay dedupe", async () => {
    const db = makeDb();
    const attribution = { project_id: "project-late", chat_id: "chat-late", payer_id: "org-a", originator_user_id: "user-late" };
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "released-micros:1", run_id: "released-micros", space_id: "s", estimated_tokens: 100,
      max_charge_micros: 10_000, ...attribution,
    })).status).toBe(201);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/release", { run_id: "released-micros" })).body)
      .toMatchObject({ released: true });

    const events: Record<string, unknown>[] = [];
    const receipt = { run_id: "released-micros", actual_tokens: 37, input_tokens: 30, output_tokens: 7,
      model_id: "openrouter/example/model", charge_micros: 6_500, rate_card_version: "test-card" };
    const settled = await post(db, "/internal/usage/llm-tokens/reservations/settle", receipt, events);
    expect(settled).toMatchObject({ status: 200, body: { settled: true, charge_micros: 6_500,
      price_status: "priced", max_charge_micros: 10_000, deduplicated: false } });
    expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='released-micros:1'").get())
      .toEqual({ status: "settled" });
    expect(db.db.prepare(`SELECT project_id,chat_id,payer_id,originator_user_id,quantity,unit,rate_card_version,cost_credits,
      charge_micros,provider_cost_micros,price_status,decision FROM usage_events WHERE run_id='released-micros'`).get())
      .toEqual({ project_id: "project-late", chat_id: "chat-late", payer_id: "org-a", originator_user_id: "user-late",
        quantity: 37, unit: "tokens", rate_card_version: "test-card", cost_credits: null, charge_micros: 6_500,
        provider_cost_micros: null, price_status: "priced", decision: "charged_after_release" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "meter", event_id: "llm-run:released-micros",
      project_id: "project-late", chat_id: "chat-late", payer_id: "org-a", originator_user_id: "user-late",
      quantity: 37, unit: "tokens", charge_micros: 6_500, payer_kind: "plan_quota", decision: "charged_after_release" });
    expect(db.db.prepare("SELECT usage_event_id,payer_kind,payer_id,charge_micros FROM credit_wallet_usage_ledger").all())
      .toEqual([{ usage_event_id: "llm-run:released-micros", payer_kind: "space_wallet", payer_id: "org-a", charge_micros: 6_500 }]);

    const replay = await post(db, "/internal/usage/llm-tokens/reservations/settle", receipt, events);
    expect(replay).toMatchObject({ status: 200, body: { settled: true, deduplicated: true,
      actual_tokens: 37, max_charge_micros: 10_000 } });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='released-micros'").get())
      .toEqual({ count: 1 });
    expect(events).toHaveLength(1);
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM credit_wallet_usage_ledger WHERE usage_event_id='llm-run:released-micros'").get())
      .toEqual({ count: 1 });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM credit_ledger WHERE entry_type='debit'").get())
      .toEqual({ count: 0 });
  });

  it("settles concurrent duplicate receipts once and sends one meter event", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "parallel-settle:1", run_id: "parallel-settle", space_id: "s", estimated_tokens: 500 });
    const events: Record<string, unknown>[] = [];
    const results = await Promise.all(Array.from({ length: 5 }, () => post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "parallel-settle", actual_tokens: 73, model_id: "openrouter/example/model", cost_credits: 1,
    }, events)));
    expect(results.every(result => result.status === 200 && result.body.settled === true)).toBe(true);
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id='parallel-settle' AND event_type='llm_tokens'").get()).toEqual({ n: 1 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM llm_token_run_settlements WHERE run_id='parallel-settle' AND actual_tokens=73").get()).toEqual({ n: 1 });
    expect(events).toHaveLength(1);
  });

  it("settles a zero-token run and releases its hold without creating a usage event", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "zero:1", run_id: "zero", space_id: "s", estimated_tokens: 500 });
    const settled = await post(db, "/internal/usage/llm-tokens/reservations/settle", { run_id: "zero", actual_tokens: 0 });
    expect(settled.body).toMatchObject({ settled: true, actual_tokens: 0, deduplicated: false });
    expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='zero:1'").get()).toEqual({ status: "settled" });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id='zero'").get()).toEqual({ n: 0 });
    expect(db.db.prepare("SELECT actual_tokens FROM llm_token_run_settlements WHERE run_id='zero'").get()).toEqual({ actual_tokens: 0 });
  });

  it("caps holds at two hours and renews only active run leases", async () => {
    const db = makeDb();
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "lease:bad", run_id: "lease-bad", space_id: "s", estimated_tokens: 20, expires_in_seconds: 7201,
    })).status).toBe(400);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "lease:1", run_id: "lease", space_id: "s", estimated_tokens: 20, expires_in_seconds: 60,
    })).status).toBe(201);
    const renewed = await post(db, "/internal/usage/llm-tokens/reservations/renew", { run_id: "lease", lease_seconds: 120 });
    expect(renewed.body).toMatchObject({ renewed: true, reservations: 1 });
    expect(Date.parse(String(renewed.body.expires_at))).toBeGreaterThan(Date.now() + 100_000);
    db.db.prepare("UPDATE llm_token_reservations SET expires_at=? WHERE id='lease:1'").run(new Date(Date.now() - 1_000).toISOString());
    expect(await post(db, "/internal/usage/llm-tokens/reservations/renew", { run_id: "lease", lease_seconds: 120 }))
      .toMatchObject({ status: 409, body: { error_code: "reservation_not_renewable" } });
  });

  it("sweeps expired holds, excludes them from admission, and still settles late provider usage", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "expiry:1", run_id: "expiry", space_id: "s", estimated_tokens: 500 });
    db.db.prepare("UPDATE llm_token_reservations SET expires_at=? WHERE id='expiry:1'").run(new Date(Date.now() - 1_000).toISOString());
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "after-expiry:1", run_id: "after-expiry", space_id: "s", estimated_tokens: 1_000_000,
    })).status).toBe(201);
    expect(await expireLlmTokenReservations(db as never)).toBe(1);
    expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='expiry:1'").get()).toEqual({ status: "expired" });
    const settled = await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "expiry", actual_tokens: 25, model_id: "openrouter/example/model", cost_credits: 1,
    });
    expect(settled.body).toMatchObject({ settled: true, actual_tokens: 25 });
    expect(db.db.prepare("SELECT decision FROM usage_events WHERE run_id='expiry'").get()).toEqual({ decision: "charged_after_release" });
    expect(db.db.prepare("SELECT status FROM llm_token_reservations WHERE id='expiry:1'").get()).toEqual({ status: "settled" });
  });

  it("persists caller, guest-owner and group attribution through reservation settlement", async () => {
    const db = makeDb();
    const attribution = { payer_user_id: "caller-a", bot_owner_id: "owner-b", group_id: "group-1", project_id: "project-a", chat_id: "chat-a", payer_id: "org-a", originator_user_id: "caller-a", chain_id: "chain-1" };
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "group-run:1", run_id: "group-run", space_id: "s", estimated_tokens: 100, ...attribution,
    })).status).toBe(201);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "group-run:2", run_id: "group-run", space_id: "s", estimated_tokens: 100,
      ...attribution, bot_owner_id: "different-owner",
    })).status).toBe(409);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "group-run:3", run_id: "group-run", space_id: "s", estimated_tokens: 100,
      ...attribution, chain_id: "different-chain",
    })).status).toBe(409);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "group-run", actual_tokens: 73, input_tokens: 60, output_tokens: 13,
      model_id: "openrouter/example/model", cost_credits: 4,
    })).status).toBe(200);
    expect(db.db.prepare("SELECT payer_user_id,bot_owner_id,group_id,project_id,chat_id,payer_id,originator_user_id,chain_id,status FROM llm_token_reservations WHERE id='group-run:1'").get())
      .toEqual({ ...attribution, status: "settled" });
    expect(db.db.prepare("SELECT payer_user_id,bot_owner_id,group_id,project_id,chat_id,payer_id,originator_user_id,chain_id,quantity,input_tokens,output_tokens,provider,model_id FROM usage_events WHERE run_id='group-run' AND event_type='llm_tokens'").get())
      .toEqual({ ...attribution, quantity: 73, input_tokens: 60, output_tokens: 13, provider: "openrouter", model_id: "openrouter/example/model" });
    for (let i = 0; i < 5; i++) {
      expect(await post(db, "/internal/usage/llm-tokens/reservations/settle", {
        run_id: "group-run", actual_tokens: 73, input_tokens: 60, output_tokens: 13,
        model_id: "openrouter/example/model", cost_credits: 4,
      })).toMatchObject({ status: 200, body: { settled: true, deduplicated: true, actual_tokens: 73 } });
    }
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id='group-run' AND event_type='llm_tokens'").get())
      .toEqual({ n: 1 });
    expect(db.db.prepare("SELECT payer_id,originator_user_id FROM usage_events WHERE run_id='group-run' AND event_type='llm_tokens'").get())
      .toEqual({ payer_id: "org-a", originator_user_id: "caller-a" });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "group-run-2:1", run_id: "group-run-2", space_id: "s", estimated_tokens: 50, ...attribution, chain_id: "chain-2",
    })).status).toBe(201);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "group-run-2", actual_tokens: 47,
    })).status).toBe(200);
    const perRun = db.db.prepare("SELECT run_id,SUM(quantity) AS quantity FROM usage_events WHERE project_id='project-a' AND event_type='llm_tokens' GROUP BY run_id ORDER BY run_id").all();
    expect(perRun).toEqual([{ run_id: "group-run", quantity: 73 }, { run_id: "group-run-2", quantity: 47 }]);
    const token = await mintInternalToken(SECRET, "org-a");
    const summary = await billing.fetch(new Request("http://billing/internal/usage/project-summary?space_id=s&project_id=project-a&days=1", {
      headers: { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": token },
    }), { PLATFORM_DB: db, PLATFORM_SECRET: SECRET } as never, { waitUntil() {} } as never);
    expect(summary.status).toBe(200);
    const summaryBody = await summary.json() as { project_id: string; breakdown: Array<{ event_type: string; quantity: number }> };
    expect(summaryBody.project_id).toBe("project-a");
    expect(summaryBody.breakdown.filter(row => row.event_type === "llm_tokens").reduce((total, row) => total + row.quantity, 0)).toBe(120);
  });

  it("stores provider priced LLM settlement in micro-USD and leaves integer credits unset", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "micros:1", run_id: "micros", space_id: "s", estimated_tokens: 500,
    });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "micros", actual_tokens: 100, model_id: "openrouter/example/model", cost_credits: 1,
      provider_cost_usd: 0.005,
    })).status).toBe(200);
    expect(db.db.prepare("SELECT cost_credits,provider_cost_micros,charge_micros,rate_card_version FROM usage_events WHERE run_id='micros'").get())
      .toEqual({ cost_credits: null, provider_cost_micros: 5_000, charge_micros: 6_500,
        rate_card_version: "naelao-rate-0d8055c2388bc911ebcdc6acff8ccfc220a68d75b42195deca35ba6e613ae502" });
    expect(db.db.prepare("SELECT usage_event_id,payer_kind,payer_id,charge_micros,provider_cost_micros FROM credit_wallet_usage_ledger").get())
      .toEqual({ usage_event_id: "llm-run:micros", payer_kind: "space_wallet", payer_id: "org-a", charge_micros: 6_500, provider_cost_micros: 5_000 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "micros", actual_tokens: 100, model_id: "openrouter/example/model", provider_cost_usd: 0.005,
    })).body).toMatchObject({ settled: true, deduplicated: true });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_wallet_usage_ledger").get()).toEqual({ n: 1 });
  });

  it("persists bounded OpenRouter generation IDs for daily reconciliation", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "generation:1", run_id: "generation-run", space_id: "s", estimated_tokens: 500,
    });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "generation-run", actual_tokens: 10, model_id: "openrouter/example/model", provider_cost_usd: 0.001,
      provider_generation_ids: ["gen-alpha", "gen-beta"],
    })).status).toBe(200);
    expect(db.db.prepare("SELECT usage_event_id,generation_id,model_id FROM openrouter_generation_receipts ORDER BY generation_id").all())
      .toEqual([{ usage_event_id: "llm-run:generation-run", generation_id: "gen-alpha", model_id: "openrouter/example/model" },
        { usage_event_id: "llm-run:generation-run", generation_id: "gen-beta", model_id: "openrouter/example/model" }]);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "invalid-generation", actual_tokens: 10, model_id: "openrouter/example/model", provider_generation_ids: ["bad-id"],
    })).status).toBe(400);
  });

  it("never turns positive platform token usage into a zero charge", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "zero-cost:1", run_id: "zero-cost", space_id: "s", estimated_tokens: 100, max_charge_micros: 5_000,
    });
    const settled = await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "zero-cost", actual_tokens: 10, model_id: "openrouter/example/model", provider_cost_usd: 0,
    });
    expect(settled.body).toMatchObject({ charge_micros: 1, provider_cost_micros: 0, price_status: "priced" });
  });

  it("caps anomalous provider receipts at the amount reserved before dispatch", async () => {
    const db = makeDb();
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "capped:1", run_id: "capped", space_id: "s", estimated_tokens: 500, max_charge_micros: 15_000,
    })).status).toBe(201);
    const settled = await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "capped", actual_tokens: 10, model_id: "openrouter/example/model", provider_cost_usd: 999,
    });
    expect(settled.body).toMatchObject({ settled: true, charge_micros: 15_000, provider_cost_micros: 999_000_000,
      price_status: "estimated", price_capped: true });
    expect(db.db.prepare("SELECT charge_micros,provider_cost_micros,price_status,metadata_json FROM usage_events WHERE run_id='capped'").get())
      .toEqual({ charge_micros: 15_000, provider_cost_micros: 999_000_000, price_status: "estimated", metadata_json: '{"price_capped":true}' });
    expect(db.db.prepare("SELECT id,status,max_charge_micros FROM llm_token_reservations WHERE run_id='capped'").get())
      .toEqual({ id: "capped:1", status: "settled", max_charge_micros: 15_000 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "capped", actual_tokens: 10, model_id: "openrouter/example/model", provider_cost_usd: 999,
    })).body).toMatchObject({ settled: true, deduplicated: true, max_charge_micros: 15_000 });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='capped'").get()).toEqual({ count: 1 });
    expect(db.db.prepare("SELECT COUNT(*) AS count FROM credit_wallet_usage_ledger").get()).toEqual({ count: 0 });
  });

  it("reprices a missing-cost row once from deferred evidence and respects the original ceiling", async () => {
    const db = makeDb();
    await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "deferred:1", run_id: "deferred", space_id: "s", estimated_tokens: 500, max_charge_micros: 15_000,
    });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/settle", {
      run_id: "deferred", actual_tokens: 100, input_tokens: 80, output_tokens: 20,
      model_id: "openrouter/example/model", price_missing: true,
    })).body).toMatchObject({ settled: true, charge_micros: null, price_status: "missing", max_charge_micros: 15_000 });
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM credit_wallet_usage_ledger").get()).toEqual({ n: 0 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reprice", {
      run_id: "deferred", provider_cost_usd: 0.001, charge_micros: 11_500, price_status: "priced",
    })).body).toMatchObject({ repriced: true, deduplicated: false, charge_micros: 1_300 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reprice", {
      run_id: "deferred", provider_cost_usd: 0.001, charge_micros: 11_500, price_status: "priced",
    })).body).toMatchObject({ repriced: true, deduplicated: true, charge_micros: 1_300 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reprice", {
      run_id: "deferred", charge_micros: 15_001, price_status: "estimated",
    })).status).toBe(409);
    expect(db.db.prepare("SELECT charge_micros,provider_cost_micros,price_status FROM usage_events WHERE run_id='deferred'").get())
      .toEqual({ charge_micros: 1_300, provider_cost_micros: 1_000, price_status: "priced" });
    expect(db.db.prepare("SELECT usage_event_id,payer_kind,payer_id,charge_micros FROM credit_wallet_usage_ledger").get())
      .toEqual({ usage_event_id: "llm-run:deferred", payer_kind: "space_wallet", payer_id: "org-a", charge_micros: 1_300 });
  });

  it("reprices a project service LLM row using its persisted event ceiling", async () => {
    const db = makeDb();
    expect((await post(db, "/billing/usage", { schema_version: 2, event_type: "project_llm_tokens", quantity: 100, unit: "tokens",
      idempotency_key: "project-run:llm", space_id: "s", project_id: "project-1", run_id: "project-run",
      provider: "openrouter", model_id: "openrouter/example/model", rate_card_version: "test-card",
      price_missing: true, price_cap_micros: 2_000 })).status).toBe(201);
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reprice", {
      run_id: "project-run", provider_cost_usd: 0.001, charge_micros: 1_300, price_status: "priced",
    })).body).toMatchObject({ repriced: true, charge_micros: 1_300 });
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reprice", {
      run_id: "project-run", provider_cost_usd: 0.003, charge_micros: 3_450, price_status: "priced",
    })).status).toBe(409);
    expect(db.db.prepare("SELECT event_type,charge_micros,provider_cost_micros,price_status,metadata_json FROM usage_events WHERE run_id='project-run'").get())
      .toEqual({ event_type: "project_llm_tokens", charge_micros: 1_300, provider_cost_micros: 1_000,
        price_status: "priced", metadata_json: '{"price_missing":true,"price_cap_micros":2000,"price_reconciled":true,"price_capped":false}' });
  });

  it("rejects group attribution without both its payer and bot owner", async () => {
    const db = makeDb();
    expect((await post(db, "/internal/usage/llm-tokens/reservations/reserve", {
      reservation_id: "bad-group:1", run_id: "bad-group", space_id: "s", estimated_tokens: 1, group_id: "group-1",
    })).status).toBe(400);
  });

  it("records the credit windows once the real charge is known, when the hold had no price ceiling (B7 shadow)", async () => {
    const db = makeDb();
    const waits: Promise<unknown>[] = [];
    const env = { PLATFORM_DB: db, PLATFORM_SECRET: SECRET, QUOTA_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} },
      BILLING_EVENTS: { send: async () => {} },
      SPACES_WORKER: { fetch: async () => Response.json({ plan: { cycle_start: "2026-01-01T00:00:00.000Z", cycle_end: "2036-01-01T00:00:00.000Z",
        included_credits: 1_000, window_credits: { per5h: 5, perDay: 100, perWeek: 100 } } }) } };
    const call = async (path: string, body: unknown) => billing.fetch(new Request(`http://billing${path}`, { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": await mintInternalToken(SECRET, "org-a") },
      body: JSON.stringify(body) }), env as never, { waitUntil: (work: Promise<unknown>) => { waits.push(work); } } as never);
    await call("/internal/usage/llm-tokens/reservations/reserve", { reservation_id: "w:1", run_id: "window-run", space_id: "s", estimated_tokens: 10 });
    for (let attempt = 0; attempt < 2; attempt++) {
      await call("/internal/usage/llm-tokens/reservations/settle", { run_id: "window-run", actual_tokens: 7, model_id: "openrouter/example/model", charge_micros: 70_000 });
    }
    await Promise.all(waits);
    expect(db.db.prepare("SELECT run_id,would_refuse FROM billing_shadow_decisions").all()).toEqual([{ run_id: "window-run", would_refuse: 1 }]);
  });
});
