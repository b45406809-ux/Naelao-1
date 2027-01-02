import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { getPlanLimits, payerTier, type PlanTier } from "@naelao/entitlements";
import { planModelCatalog } from "@naelao/billing-core";
import { ACCOUNTS_PER_APP } from "@naelao/types";
import { PLAN_STORAGE_BYTES } from "../../workers/billing/src/storage-limit.js";
import billingWorker from "../../workers/billing/src/index.js";
import agentsWorker from "../../workers/agents/src/index.js";
import { modelOutsidePlan, ownKeyAllowed } from "../../workers/agents/src/shared/own-key.js";
import { readBotModel } from "../../workers/agents/src/bot-model.js";
import { handleBotModel } from "../../workers/spaces/src/bot-model.js";
import { activeSpace } from "../../workers/spaces/src/routes/extension-forms.js";
import { createSubscription } from "../../workers/spaces/src/routes/event-subscriptions.js";

/** A product's signed-up person is on the plan they pay for. The product organisation itself is Free here. */
const SECRET = "plan-of-the-person-secret";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const PLANS = ["free", "growth", "business"] as const;
const root = join(__dirname, "../..");

async function setup() {
  const db = createFakeD1([readFileSync(join(root, "infra/release/staging-baseline-schema.sql"), "utf8"),
    ...["0373_bot_models", "0380_credit_topups", "0385_account_usage_windows", "0386_extra_usage_credits", "0387_account_credits", "0390_reservation_hold_micros"]
      .map((name) => { try { return readFileSync(join(root, `infra/migrations/${name}.sql`), "utf8"); } catch { return ""; } })]);
  db.db.exec("PRAGMA foreign_keys=OFF");
  db.db.exec("CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,space_id TEXT)");
  db.db.exec("INSERT INTO orgs(id,name,plan_tier,owner_id) VALUES('org','Product','free','owner')");
  db.db.exec("INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,created_at,updated_at) VALUES('prod','org','type','Product','product','active','2026-01-01','2026-01-01')");
  for (const plan of PLANS) {
    db.db.prepare("INSERT INTO product_end_users(product_space_id,end_user_id,email) VALUES('prod',?,?)").run(`p-${plan}`, `${plan}@example.test`);
    if (plan !== "free") db.db.prepare("INSERT INTO product_user_subscriptions(product_id,end_user_id,plan_tier,status) VALUES('prod',?,?,'active')").run(`p-${plan}`, plan);
    db.db.prepare("INSERT INTO spaces(id,tenant_id,spacetype_id,name,status,created_by) VALUES(?,'org','type',?,'active',?)").run(`space-${plan}`, plan, `p-${plan}`);
  }
  const env = { ENVIRONMENT: "staging", PLATFORM_SECRET: SECRET, PLATFORM_DB: db, CREDIT_LIMITS_ENABLED: "true", NEW_PRICING_ENABLED: "true",
    QUOTA_CACHE: { async get() { return null; }, async put() {}, async delete() {} }, BILLING_EVENTS: { async send() {} },
    ARTIFACTS: { async list() { return { objects: [], truncated: false }; } } } as never;
  const headers = { "x-naelao-tenant-id": "org", "x-naelao-internal-token": await mintInternalToken(SECRET, "org") };
  const billing = async (path: string) => (await billingWorker.fetch(
    await signInternalRequest(new Request(`https://billing.naelao.com${path}`, { headers }), SECRET), env, ctx)).json() as Promise<Record<string, unknown>>;
  const agents = (path: string, userId: string) => agentsWorker.fetch(new Request(`https://agents.naelao.com${path}`,
    { headers: { ...headers, "x-naelao-user-id": userId } }), env, ctx);
  return { db: db as unknown as D1Database, raw: db.db, billing, agents };
}

let h: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  // The public model list and webhook address checks must not reach the network.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] }))));
  h = await setup();
});
afterAll(() => { vi.unstubAllGlobals(); });

describe.each(PLANS)("a signed-up person on %s, in a Free product organisation", (plan) => {
  const space = `space-${plan}`, person = `p-${plan}`;
  const by = <T,>(free: T, growth: T, business: T): T => plan === "free" ? free : plan === "growth" ? growth : business;

  it("is found by who asks and by whose Space it is (Deep Solve, command computer, runs)", async () => {
    await expect(payerTier(h.db, "org", { userId: person })).resolves.toBe(plan);
    await expect(payerTier(h.db, "org", { spaceId: space })).resolves.toBe(plan);
    await expect(payerTier(h.db, "org", { userId: "builder", spaceId: space })).resolves.toBe(plan);
  });

  it("gets their own limit of schedules and of bots at once", async () => {
    await expect(h.billing(`/internal/usage/plan-limit?space_id=${space}&what=schedules`)).resolves.toMatchObject({ limit: by(2, 20, 100) });
    await expect(h.billing(`/internal/usage/plan-limit?space_id=${space}&what=runs`)).resolves.toMatchObject({ limit: by(1, 3, 10) });
  });

  it("gets their own usage, storage and dictation plan from billing", async () => {
    await expect(h.billing(`/internal/usage/llm-tokens/check?space_id=${space}`)).resolves.toMatchObject({ plan_tier: plan });
    await expect(h.billing(`/internal/usage/infra-credits/check?space_id=${space}`)).resolves.toMatchObject({ plan_tier: plan });
    await expect(h.billing(`/internal/usage/stt/summary?space_id=${space}`)).resolves.toMatchObject({ plan_tier: plan });
    await expect(h.billing(`/internal/usage/storage/check?space_id=${space}`)).resolves.toMatchObject({ limit_bytes: PLAN_STORAGE_BYTES[plan] });
    expect(PLAN_STORAGE_BYTES[plan]).toBeGreaterThan(by(0, PLAN_STORAGE_BYTES.free!, PLAN_STORAGE_BYTES.growth!));
  });

  it("gets their own number of accounts per app", async () => {
    expect(ACCOUNTS_PER_APP[await payerTier(h.db, "org", { spaceId: space })]).toBe(by(1, 3, 10));
  });

  it("gets their own public form and extension storage limits", async () => {
    const found = await activeSpace(h.db, "org", space);
    expect(getPlanLimits(found!.plan_tier as PlanTier).public_forms).toBe(by(1, 5, 20));
    expect(getPlanLimits(await payerTier(h.db, "org", { spaceId: space })).extension_storage_mb).toBe(by(10, 50, 100));
  });

  it("gets their own webhooks", async () => {
    h.raw.prepare("INSERT OR IGNORE INTO projects(id,space_id) VALUES(?,?)").run(`project-${plan}`, space);
    const made = await createSubscription({ db: h.db, platformSecret: SECRET, spaceId: space, tenantId: "org", userId: person },
      { url: "https://hooks.example.com/x", events: ["run.completed"], project_id: `project-${plan}` });
    expect(made.status).toBe(by(403, 201, 201));
  });

  it("sees their own model list, and their own Space bot keeps a model their plan has", async () => {
    const list = await (await h.agents(`/spaces/${space}/models/catalog`, person)).json() as { plan_tier: string };
    expect(list.plan_tier).toBe(plan);
    await expect((await h.agents("/models/catalog", person)).json()).resolves.toMatchObject({ plan_tier: plan });
    const own = planModelCatalog(plan).at(-1)!.model;
    const set = await handleBotModel({ method: "PUT", db: h.db, tenantId: "org", spaceId: space, projectId: "bot", userId: person,
      isProductUser: false, body: { model: own }, loadBot: async () => ({ ok: true, ownerUserId: person }), spaceRole: async () => "owner" });
    expect(set.status).toBe(200);
    await expect(readBotModel(h.db, "org", space, "bot")).resolves.toBe(own);
  });

  it("may use their own OpenRouter key and unlisted models only on a paid plan", async () => {
    await expect(ownKeyAllowed(h.db, "org", space)).resolves.toBe(plan !== "free");
    await expect(modelOutsidePlan(h.db, "org", space, "openrouter/vendor/unlisted")).resolves.toBe(plan === "free");
  });

  it("may stream a run live only on a paid plan", async () => {
    const response = await h.agents(`/spaces/${space}/sessions/s/agent/runs/r/stream`, person);
    expect(response.status).toBe(by(403, 200, 200));
    await response.body?.cancel();
  });
});

describe("the shared lookup", () => {
  it("is Free once a cancelled plan has ended, and the organisation's plan outside a product", async () => {
    h.raw.exec("UPDATE product_user_subscriptions SET status='cancelled',current_period_end='2000-01-01' WHERE end_user_id='p-growth'");
    await expect(payerTier(h.db, "org", { userId: "p-growth" })).resolves.toBe("free");
    h.raw.exec("UPDATE product_user_subscriptions SET status='active',current_period_end=NULL WHERE end_user_id='p-growth'");
    h.raw.exec("INSERT INTO orgs(id,name,plan_tier,owner_id) VALUES('own','Own','business','boss')");
    await expect(payerTier(h.db, "own", { userId: "boss" })).resolves.toBe("business");
  });

  it("is the only way a plan is read: no other code asks the organisation for it", () => {
    // Billing keeps its own fallback (it also reads `subscriptions`); retention and new Spaces read the person first.
    const allowed = ["workers/billing/src/index.ts", "workers/spaces/src/create-space.ts", "packages/billing-core/src/record-retention.ts", "packages/entitlements/src/index.ts"];
    const found: string[] = [];
    for (const area of ["workers", "packages"]) for (const name of readdirSync(join(root, area))) {
      let files: string[] = [];
      try { files = readdirSync(join(root, area, name, "src"), { recursive: true }) as string[]; } catch { continue; }
      for (const file of files.filter((f) => f.endsWith(".ts") && !f.includes(".test."))) {
        const path = `${area}/${name}/src/${file}`, text = readFileSync(join(root, path), "utf8");
        if (!allowed.includes(path) && /plan_tier FROM orgs|o\.plan_tier|getTenantTier\(|requireFeature\(/.test(text)) found.push(path);
      }
    }
    expect(found).toEqual([]);
  });
});
