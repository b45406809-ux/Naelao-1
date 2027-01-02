import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import billingWorker from "../../workers/billing/src/index.js";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { recordCreditTopup } from "../../workers/billing/src/credit-topups.js";
import { creditRoomMicros, extraUsage, takeFromTopups } from "../../workers/billing/src/extra-usage.js";

/** D10.M11 step 1: cloud computer time and searches come out of the plan's credits, not a separate allowance. */
const SECRET = "new-pricing-secret";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function setup(newPricing = true, extra: Record<string, unknown> = {}) {
  const db = createFakeD1([readFileSync(join(__dirname, "../../infra/release/staging-baseline-schema.sql"), "utf8"),
    readFileSync(join(__dirname, "../../infra/migrations/0380_credit_topups.sql"), "utf8"),
    readFileSync(join(__dirname, "../../infra/migrations/0385_account_usage_windows.sql"), "utf8"),
    readFileSync(join(__dirname, "../../infra/migrations/0386_extra_usage_credits.sql"), "utf8"),
    readFileSync(join(__dirname, "../../infra/migrations/0387_account_credits.sql"), "utf8"),
    readFileSync(join(__dirname, "../../infra/migrations/0390_reservation_hold_micros.sql"), "utf8")]);
  db.db.exec("PRAGMA foreign_keys=OFF");
  const env = { ENVIRONMENT: "test", PLATFORM_SECRET: SECRET, PLATFORM_DB: db, CREDIT_LIMITS_ENABLED: "true",
    ...(newPricing ? { NEW_PRICING_ENABLED: "true" } : {}),
    QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} },
    BILLING_EVENTS: { async send() {} }, ...extra } as never;
  const headers = { "content-type": "application/json", "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": await mintInternalToken(SECRET, "org-a") };
  const call = async (path: string, body?: unknown, method = "POST", role?: string) => {
    const sent = role ? { ...headers, "x-naelao-role": role } : headers;
    return billingWorker.fetch(await signInternalRequest(new Request(`https://billing.naelao.com${path}`,
      body === undefined ? { headers: sent } : { method, headers: sent, body: JSON.stringify(body) }), SECRET), env, ctx);
  };
  const hold = (id: string, credits: number, spaceId = "space-a") => call("/internal/workflows/budget/reserve",
    { reservation_id: id, workflow_id: id, space_id: spaceId, budget_key: "container:x", credits, expires_at: new Date(Date.now() + 60_000).toISOString() });
  const spend = (micros: number, person: string | null = null) => db.db.prepare(`INSERT INTO usage_events(id,org_id,space_id,event_type,quantity,recorded_at,payer_kind,charge_micros,originator_user_id,schema_version)
    VALUES(?,'org-a','space-a','llm_tokens',1,?,'plan_quota',?,?,2)`).run(crypto.randomUUID(), new Date().toISOString(), micros, person);
  return { db, call, hold, spend };
}

describe("new pricing: one pool of credits", () => {
  it("refuses cloud computer time once AI use has taken the 5-hour window, and says when it refills", async () => {
    const { hold, spend, call } = await setup();
    expect((await hold("open", 1)).status).toBe(201); // first use opens the window
    spend(100_000); // 10 of Free's 15 credits per 5 hours
    expect((await hold("a", 4)).status).toBe(201);
    expect((await hold("b", 1)).status).toBe(402);
    await expect((await call("/internal/usage/infra-credits/check")).json()).resolves.toMatchObject({ allowed: false, current: 15, limit: 15, window: "5h" });
    await expect((await call("/internal/usage/llm-tokens/check")).json()).resolves.toMatchObject({ allowed: false, message: "The 5-hour usage is used up" });
  });

  it("opens a new 5-hour window after the last one ended, while the week keeps counting", async () => {
    const { db, hold, spend } = await setup();
    expect((await hold("open", 1)).status).toBe(201);
    const earlier = (hours: number) => {
      db.db.prepare("UPDATE account_usage_windows SET anchor_at=?,five_started_at=?").run(
        new Date(Date.now() - 3 * 86_400_000).toISOString(), new Date(Date.now() - hours * 3_600_000).toISOString());
      db.db.prepare("UPDATE usage_events SET recorded_at=?").run(new Date(Date.now() - hours * 3_600_000 + 1_000).toISOString());
      db.db.exec("DELETE FROM workflow_budget_reservations");
    };
    spend(590_000); // 59 of the week's 60
    earlier(6);
    expect((await hold("a", 2)).status).toBe(402);
    expect((await hold("b", 1)).status).toBe(201);
  });

  it("keeps a fifth of each window for scheduled runs while a schedule is active", async () => {
    const { db, hold, spend, call } = await setup();
    db.db.exec("INSERT INTO scheduled_jobs(id,space_id,tenant_id,project_id,name,cron_expression,script_name,created_by_user_id) VALUES('j','space-a','org-a','p','n','* * * * *','s','owner')");
    expect((await hold("open", 1)).status).toBe(201);
    spend(110_000); // 11 of 15; chats may use 12
    expect((await hold("a", 1)).status).toBe(402);
    expect((await hold("scheduled-job:1", 3)).status).toBe(201);
    await expect((await call("/internal/usage/llm-tokens/check")).json()).resolves.toMatchObject({ limit: 12 });
  });

  it("charges one isolate run its price, not a whole credit", async () => {
    const { db, call } = await setup();
    await call("/billing/usage", { schema_version: 2, space_id: "space-a", event_type: "infra_credits", quantity: 1, unit: "credits", charge_micros: 10_000,
      runtime_tier: 2, payer_kind: "platform", decision: "charged", idempotency_key: "r1" });
    expect(db.db.prepare("SELECT charge_micros FROM usage_events").get()).toEqual({ charge_micros: 100 });
  });

  it("keeps the separate allowance while the switch is off", async () => {
    const { hold, spend } = await setup(false);
    spend(3_000_000);
    expect((await hold("a", 100)).status).toBe(201);
  });

  it("counts a signed-up person's computer time and searches against their own plan", async () => {
    const { db, hold, call } = await setup();
    db.db.exec(`INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,created_at,updated_at) VALUES('p','org-a','t','P','p','active','','');
      INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('p','sam');
      INSERT INTO spaces(id,tenant_id,spacetype_id,name,created_by) VALUES('sams','org-a','t','S','sam')`);
    const search = await call("/billing/usage", { schema_version: 2, space_id: "sams", event_type: "web_search", quantity: 1, unit: "invocations",
      provider: "tavily", provider_cost_micros: 8_000, charge_micros: 0, payer_kind: "platform", decision: "not_billable", idempotency_key: "s1" });
    expect(search.status).toBeLessThan(300);
    expect(db.db.prepare("SELECT charge_micros,provider_cost_micros,payer_kind,decision,originator_user_id FROM usage_events WHERE event_type='web_search'").get())
      .toEqual({ charge_micros: 10_400, provider_cost_micros: 8_000, payer_kind: "plan_quota", decision: "charged", originator_user_id: "sam" });
    expect((await hold("c", 13, "sams")).status).toBe(201); // 1.04 searched + 13 held
    expect((await hold("d", 1, "sams")).status).toBe(402);
    await expect((await call("/internal/usage/infra-credits/check?space_id=sams")).json()).resolves.toMatchObject({ current: 15, limit: 15 });
    // The organisation's own use is not touched by Sam's.
    expect((await hold("e", 15)).status).toBe(201);
  });
});

describe("new pricing: extra usage", () => {
  const llm = (credits: number, key: string, person?: string) => ({ schema_version: 2, space_id: "space-a", event_type: "llm_tokens", quantity: 1, unit: "tokens",
    charge_micros: credits * 10_000, payer_kind: "plan_quota", decision: "charged", idempotency_key: key, ...(person ? { originator_user_id: person } : {}) });

  it("spends bought credits only once turned on, only past a full window, and stops at the monthly limit", async () => {
    const { db, hold, call } = await setup();
    const put = (body: unknown) => call("/billing/extra-usage", body, "PUT", "owner");
    const left = () => db.db.prepare("SELECT COALESCE(remaining_micros,micros) AS left FROM credit_topups").get() as { left: number };
    db.db.prepare("INSERT INTO credit_topups(payment_id,org_id,micros,created_at,expires_at) VALUES('pay','org-a',10000000,?,?)")
      .run(new Date().toISOString(), new Date(Date.now() + 30 * 86_400_000).toISOString());
    expect((await hold("open", 15)).status).toBe(201); // the whole 5-hour window
    expect((await hold("off", 1)).status).toBe(402);
    expect((await put({ enabled: true })).status).toBe(400);
    expect((await put({ enabled: true, monthly_limit_usd: 1 })).status).toBe(200);
    db.db.exec("DELETE FROM workflow_budget_reservations");
    await call("/billing/usage", llm(10, "a")); // inside the window: no credits
    expect(left().left).toBe(10_000_000);
    await call("/billing/usage", llm(25, "b")); // 5 included, 20 from credits
    await call("/billing/usage", llm(25, "b"));
    expect(left().left).toBe(9_800_000);
    expect((await hold("more", 80)).status).toBe(201); // 80 credits of the $1 limit are left
    expect((await hold("over", 1)).status).toBe(402);
    await expect((await call("/billing/extra-usage")).json()).resolves.toMatchObject({ enabled: true, monthly_limit_usd: 1, spent_this_month_usd: 0.2, balance_credits: 980 });
  });
});

describe("new pricing: storage", () => {
  const bucket = (sizes: Record<string, number>) => ({ list: async ({ prefix }: { prefix: string }) =>
    ({ objects: Object.entries(sizes).filter(([key]) => key.startsWith(prefix)).map(([key, size]) => ({ key, size })), truncated: false }) });

  it("refuses a Free account's new files at 1 GB, counting only its own Spaces", async () => {
    const GB = 1024 ** 3;
    const files: Record<string, number> = { "spaces/space-a/big": GB - 1, "spaces/sams/x": 5 };
    const { db, call } = await setup(true, { WORKSPACE_R2: bucket(files) });
    db.db.exec(`INSERT INTO spaces(id,tenant_id,spacetype_id,name) VALUES('space-a','org-a','t','A');
      INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,created_at,updated_at) VALUES('p','org-a','t','P','p','active','','');
      INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('p','sam');
      INSERT INTO spaces(id,tenant_id,spacetype_id,name,created_by) VALUES('sams','org-a','t','S','sam')`);
    const check = async (space: string) => (await call(`/internal/usage/storage/check?space_id=${space}`)).json();
    await expect(check("space-a")).resolves.toMatchObject({ allowed: true, used_bytes: GB - 1, limit_bytes: GB });
    files["spaces/space-a/more"] = 1; // nothing is remembered without a cache, so the next check sees it
    await expect(check("space-a")).resolves.toMatchObject({ allowed: false, used_bytes: GB });
    await expect(check("sams")).resolves.toMatchObject({ allowed: true, used_bytes: 5 });
  });
});

describe("new pricing: counts per plan", () => {
  it("refuses one more than the plan allows, counting each account on its own, and lets exempt accounts through", async () => {
    const { db, call } = await setup();
    db.db.exec(`INSERT INTO spaces(id,tenant_id,spacetype_id,name,created_by) VALUES('space-a','org-a','t','A','owner');
      INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,created_at,updated_at) VALUES('p','org-a','t','P','p','active','','');
      INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('p','sam');
      INSERT INTO spaces(id,tenant_id,spacetype_id,name,created_by) VALUES('sams','org-a','t','S','sam');
      INSERT INTO scheduled_jobs(id,space_id,tenant_id,project_id,name,cron_expression,script_name,created_by_user_id)
        VALUES('j1','sams','org-a','p','n','* * * * *','s','sam'), ('j2','sams','org-a','p','n','* * * * *','s','sam')`);
    const check = async (what: string, space: string) => (await call(`/internal/usage/plan-limit?what=${what}&space_id=${space}`)).json();
    await expect(check("schedules", "sams")).resolves.toMatchObject({ applies: true, allowed: false, used: 2, limit: 2, account: "sam",
      message: "Your plan allows 2 active schedules. Growth allows 20." });
    await expect(check("schedules", "space-a")).resolves.toMatchObject({ applies: true, allowed: true, used: 0, account: "org" });
    await expect(check("phone_numbers", "sams")).resolves.toMatchObject({ allowed: false, limit: 0 });
    await expect(check("people", "space-a")).resolves.toMatchObject({ applies: true, used: 0, limit: 1 });
    await expect(check("browsers", "sams")).resolves.toMatchObject({ allowed: true, limit: 1, account: "sam" });
    const off = await setup(false);
    await expect((await off.call("/internal/usage/plan-limit?what=schedules&space_id=space-a")).json()).resolves.toEqual({ applies: false });
    const exempt = await setup(true, { QUOTA_OVERAGE_PEOPLE: "sam" });
    exempt.db.db.exec(`UPDATE orgs SET allow_quota_overage=1`);
    exempt.db.db.exec(`INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,created_at,updated_at) VALUES('p','org-a','t','P','p','active','',''); INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('p','sam'); INSERT INTO spaces(id,tenant_id,spacetype_id,name,created_by) VALUES('sams','org-a','t','S','sam')`);
    await expect((await exempt.call("/internal/usage/plan-limit?what=phone_numbers&space_id=sams")).json()).resolves.toEqual({ applies: false });
  });
});

describe("new pricing: what the usage screen is told", () => {
  it("gives each window's share and refill time, and nothing while the switch is off", async () => {
    const { db, call } = await setup();
    db.db.exec("INSERT INTO usage_events(id,org_id,event_type,quantity,unit,recorded_at,schema_version,payer_kind,charge_micros) VALUES('u','org-a','infra_credits',12,'credits','" + new Date().toISOString() + "',2,'plan_quota',120000)");
    const body = await (await call("/internal/usage/windows?user_id=owner")).json() as { available: boolean; windows: Array<{ kind: string; used_percent: number; resets_at: string }> };
    expect(body.available).toBe(true);
    expect(body.windows.map((window) => window.kind)).toEqual(["5h", "week"]);
    expect(body.windows[1]!.used_percent).toBe(20);
    expect(Date.parse(body.windows[0]!.resets_at)).toBeGreaterThan(Date.now());
    const off = await setup(false);
    await expect((await off.call("/internal/usage/windows?user_id=owner")).json()).resolves.toEqual({ available: false });
  });
});

describe("new pricing: a signed-up person's own extra credits", () => {
  it("are bought for that person, off until switched on with a limit, and never the organisation's", async () => {
    const { db, call } = await setup();
    db.db.exec(`INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,created_at,updated_at) VALUES('p','org-a','t','P','p','active','','');
      INSERT INTO product_end_users(product_space_id,end_user_id) VALUES('p','sam')`);
    const paid = (id: string, metadata: Record<string, string>) => recordCreditTopup({ type: "payment.success", providerEventId: id, variantOrPriceId: "plan_small",
      currency: "USD", amountCents: 1200, metadata: { org_id: "org-a", credits: "1000", ...metadata } } as never, db as never, { WHOP_TOPUP_1000_PLAN_ID: "plan_small" });
    await expect(paid("pay-sam", { end_user_id: "sam" })).resolves.toBe(true);
    const mine = async (body: Record<string, unknown>) => (await call("/internal/product-user-extra-usage", { end_user_id: "sam", ...body })).json();
    await expect(mine({ action: "get" })).resolves.toMatchObject({ available: true, enabled: false, balance_credits: 1000 });
    await expect((await call("/billing/extra-usage")).json()).resolves.toMatchObject({ balance_credits: 0 });
    await expect(extraUsage(db as never, "org-a", "sam")).resolves.toMatchObject({ enabled: false });
    expect((await call("/internal/product-user-extra-usage", { end_user_id: "sam", action: "set", enabled: true })).status).toBe(400);
    await expect(mine({ action: "set", enabled: true, monthly_limit_usd: 5 })).resolves.toEqual({ enabled: true });
    expect(creditRoomMicros(await extraUsage(db as never, "org-a", "sam"))).toBe(5_000_000);
    expect(creditRoomMicros(await extraUsage(db as never, "org-a"))).toBe(0);
    await expect(takeFromTopups(db as never, "org-a", 400)).resolves.toBe(0);
    await expect(takeFromTopups(db as never, "org-a", 400, "sam")).resolves.toBe(400);
  });
});
