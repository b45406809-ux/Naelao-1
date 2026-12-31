import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import worker from "./index.js";
import { SpaceTypeRegistryDO } from "./do/SpaceTypeRegistryDO.js";
import { computerSettingsError, gateSettingsChange, initialPlanSubscription, planUsageFromConfig, readPlanSubscription, type PlanSubscription } from "./routes/space-plan.js";

const secret = "plan-class-test-secret";
const billing = { classId: "personal_assistant", shownPlans: ["A", "B", "C"], markupPct: 20, defaultPlan: "A" };
const sub = (over: Partial<PlanSubscription> = {}): PlanSubscription => ({
  classId: "personal_assistant", level: "A", markupPct: 20, status: "trial", shownPlans: ["A", "B", "C"],
  cycleStart: new Date(Date.now() - 10 * 86_400_000).toISOString(), cycleEnd: new Date(Date.now() + 20 * 86_400_000).toISOString(), ...over,
});

function harness(opts: { config?: Record<string, unknown>; manifest?: unknown; env?: Record<string, string> } = {}) {
  const state = { config: JSON.stringify(opts.config ?? {}), inserts: [] as unknown[][], updates: [] as unknown[][] };
  const db = {
    prepare(query: string) {
      return { bind(...args: unknown[]) {
        return {
          query, args,
          async first() {
            if (query.includes("SELECT id, tenant_id, spacetype_id FROM products")) return { id: "product-1", tenant_id: "tenant-1", spacetype_id: "type-1" };
            if (query.includes("FROM product_end_users")) return { 1: 1 };
            if (query.includes("SELECT config_json FROM products")) return { config_json: null };
            if (query.includes("SELECT 1 FROM products")) return { 1: 1 };
            if (query.includes("FROM spaces WHERE id")) return { id: "space-1", name: "S", spacetype_id: "type-1", config_json: state.config };
            if (query.includes("COUNT(*) AS n FROM space_members")) return { n: 3 };
            return null;
          },
          async run() {
            if (query.startsWith("UPDATE spaces SET config_json")) { state.config = args[0] as string; state.updates.push(args); }
            return { meta: { changes: 1 } };
          },
        };
      } };
    },
    async batch(stmts: Array<{ query: string; args: unknown[] }>) {
      for (const s of stmts) {
        if (s.query.startsWith("INSERT INTO spaces")) state.inserts.push(s.args);
        if (s.query.startsWith("UPDATE spaces SET config_json")) { state.config = s.args[0] as string; state.updates.push(s.args); }
      }
      return stmts.map(() => ({ meta: { changes: 1 } }));
    },
  } as unknown as D1Database;
  const kv = { async get(key: string) { return key.startsWith("space-type-manifest") ? opts.manifest ?? null : null; }, async put() {} };
  return { state, env: { PLATFORM_DB: db, PLATFORM_SECRET: secret, NAELAO_CONFIG_KV: kv, ENVIRONMENT: "test", ...(opts.env ?? {}) } };
}

async function call(h: ReturnType<typeof harness>, method: string, path: string, body?: unknown, role = "owner") {
  const token = await mintInternalToken(secret, "tenant-1");
  return worker.fetch(new Request(`https://spaces.test${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-role": role, "x-naelao-user-id": "u1", "x-naelao-internal-token": token },
  }), h.env as never, {} as never);
}
const withPlan = (extra: Record<string, unknown> = {}, s = sub()) => ({ productConfig: { planSubscription: s, ...extra } });

describe("template billing on the registry", () => {
  const register = (productConfig: unknown) => {
    const registry = new SpaceTypeRegistryDO({ storage: createDOStorage() } as never, {} as never);
    return registry.fetch(new Request("https://registry/register", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ authorId: "naelao", manifest: { id: "billed", name: "Billed", description: "t", version: "1", marketplace: { priceUsdPerMonth: 0 }, productConfig } }) }));
  };
  it("rejects invalid billing with 400 and the validation errors", async () => {
    const res = await register({ billing: { classId: "nope", shownPlans: [], markupPct: 500 } });
    expect(res.status).toBe(400);
    const body = await res.json() as { errors: string[] };
    expect(body.errors.length).toBeGreaterThan(1);
  });
  it("accepts valid billing", async () => {
    expect((await register({ billing })).status).toBe(200);
  });
});

describe("shell manifest plan offers", () => {
  it("shows plan_class and public offers without the Naelao/builder split or other config", async () => {
    const manifest = { id: "type-1", name: "T", version: "1", icon: "x", ui: { operatorShell: { sidebarItems: [], hiddenCoreItems: [], defaultView: "chat" } },
      productConfig: { billing, memberBilling: { secret: "builder-only" } } };
    const h = harness({ manifest });
    const res = await call(h, "GET", "/spaces/space-1/shell/manifest");
    expect(res.status).toBe(200);
    const body = await res.json() as { plan_class: { id: string }; plan_offers: Array<Record<string, unknown>> };
    expect(body.plan_class.id).toBe("personal_assistant");
    expect(body.plan_offers.map((o) => o.level)).toEqual(["A", "B", "C"]);
    expect(body.plan_offers[0]).not.toHaveProperty("naelaoMonthlyUsd");
    expect(body.plan_offers[0]).not.toHaveProperty("builderMonthlyUsd");
    expect(body.plan_offers[0]!.retailMonthlyUsd).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("builder-only");
  });
});

describe("space creation from a billed template", () => {
  it("starts the Space on the default plan as a 30-day trial", async () => {
    const h = harness({ manifest: { id: "type-1", name: "T", version: "1", productConfig: { billing: { ...billing, defaultPlan: "B" } } } });
    const res = await call(h, "POST", "/spaces/product-1/spaces", { name: "My space" }, "product_end_user");
    expect(res.status).toBe(201);
    const config = JSON.parse(h.state.inserts[0]![5] as string) as { productConfig: { planSubscription: PlanSubscription } };
    const ps = config.productConfig.planSubscription;
    expect(ps).toMatchObject({ classId: "personal_assistant", level: "B", status: "trial", markupPct: 20 });
    expect((Date.parse(ps.cycleEnd) - Date.parse(ps.cycleStart)) / 86_400_000).toBe(30);
  });
  it("leaves Spaces from an unbilled template without a plan", async () => {
    const h = harness({ manifest: { id: "type-1", name: "T", version: "1", productConfig: {} } });
    expect((await call(h, "POST", "/spaces/product-1/spaces", { name: "My space" }, "product_end_user")).status).toBe(201);
    expect(JSON.parse(h.state.inserts[0]![5] as string).productConfig?.planSubscription).toBeUndefined();
  });
  it("initialPlanSubscription refuses invalid billing", () => {
    expect(initialPlanSubscription({ classId: "x" }, new Date())).toBeNull();
  });
});

describe("GET /plan, quote, change", () => {
  it("returns the plan, offers, window credits and seat usage", async () => {
    const h = harness({ config: withPlan() });
    const body = await (await call(h, "GET", "/spaces/space-1/plan")).json() as { plan: { level: string; window_credits: { per5h: number } }; offers: unknown[]; usage: { seats: { used: number } }; gating: string };
    expect(body.plan.level).toBe("A");
    expect(body.plan.window_credits.per5h).toBeGreaterThan(0);
    expect(body.offers).toHaveLength(3);
    expect(body.usage.seats.used).toBe(3);
    expect(body.gating).toBe("shadow");
  });
  it("reports no plan for legacy Spaces", async () => {
    const body = await (await call(harness(), "GET", "/spaces/space-1/plan")).json();
    expect(body).toMatchObject({ plan: null, gating: "none" });
  });
  it("quote passes through quotePlanChange and changes nothing", async () => {
    const h = harness({ config: withPlan() });
    const res = await call(h, "POST", "/spaces/space-1/plan/quote", { to: "C" });
    const body = await res.json() as { quote: { kind: string; dueNowUsd: number; creditsNow: number } };
    expect(body.quote.kind).toBe("upgrade");
    expect(body.quote.dueNowUsd).toBeGreaterThan(0);
    expect(body.quote.creditsNow).toBeGreaterThan(0);
    expect(h.state.updates).toHaveLength(0);
    expect((await call(h, "POST", "/spaces/space-1/plan/quote", { to: "D" })).status).toBe(400);
  });
  it("change is refused with the quote while self-serve is off", async () => {
    const h = harness({ config: withPlan() });
    const res = await call(h, "POST", "/spaces/space-1/plan/change", { to: "B" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error_code: "plan_change_requires_checkout", quote: { kind: "upgrade" } });
    expect(h.state.updates).toHaveLength(0);
  });
  it("change applies upgrades now and schedules downgrades when the flag is on", async () => {
    const h = harness({ config: withPlan({}, sub({ level: "B" })), env: { PLAN_CHANGE_SELF_SERVE_ENABLED: "true" } });
    await call(h, "POST", "/spaces/space-1/plan/change", { to: "C" });
    expect(readPlanSubscription(JSON.parse(h.state.config))!.level).toBe("C");
    const res = await call(h, "POST", "/spaces/space-1/plan/change", { to: "A" });
    expect(res.status).toBe(200);
    const after = readPlanSubscription(JSON.parse(h.state.config))!;
    expect(after.level).toBe("C");
    expect(after.pendingDowngradeTo).toBe("A");
  });
  it("a product user without a membership row is refused", async () => {
    const h = harness({ config: withPlan() });
    expect((await call(h, "POST", "/spaces/space-1/plan/quote", { to: "B" }, "product_end_user")).status).toBe(403);
  });
});

describe("settings against the plan", () => {
  it("maps existing config to plan usage", () => {
    expect(planUsageFromConfig({ productConfig: { modelConfig: { effort: "ultra" }, voice: { enabled: true }, phone: { lines: [1, 2] }, browser: { enabled: true }, sandbox: { profile: "standard-2" }, concurrency: { concurrentRuns: 4 } } }))
      .toEqual({ effort: "max", voice: true, phoneLines: 2, browser: true, sandboxProfile: "standard-2", concurrentRuns: 4 });
  });
  it("only judges settings the change touches", () => {
    const before = withPlan({ phone: { lines: 9 } });
    const after = withPlan({ phone: { lines: 9 }, browser: { enabled: false } });
    expect(gateSettingsChange(sub(), before, after).ok).toBe(true);
  });
  it("preview returns violations and an upgrade quote without saving", async () => {
    const h = harness({ config: withPlan() });
    const res = await call(h, "PATCH", "/spaces/space-1/product-config?preview=1", { productConfig: { phone: { lines: 50 }, modelConfig: { effort: "ultra" } } });
    const body = await res.json() as { ok: boolean; violations: Array<{ key: string }>; upgradeTo: string | null; upgrade_quote: unknown };
    expect(body.ok).toBe(false);
    expect(body.violations.map((v) => v.key)).toContain("phoneLines");
    expect(h.state.updates).toHaveLength(0);
  });
  it("shadow mode saves and warns; enforced mode refuses with 402", async () => {
    const shadow = harness({ config: withPlan() });
    const saved = await call(shadow, "PATCH", "/spaces/space-1/product-config", { productConfig: { phone: { lines: 50 } } });
    expect(saved.status).toBe(200);
    expect((await saved.json() as { plan_warnings: unknown[] }).plan_warnings.length).toBeGreaterThan(0);
    expect(shadow.state.updates).toHaveLength(1);

    const enforced = harness({ config: withPlan(), env: { PLAN_GATING_ENFORCED: "true" } });
    const refused = await call(enforced, "PATCH", "/spaces/space-1/product-config", { productConfig: { phone: { lines: 50 } } });
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({ error_code: "plan_limit_exceeded", violations: [{ key: "phoneLines" }] });
    expect(enforced.state.updates).toHaveLength(0);
  });
  it("spaces without a plan are never gated", async () => {
    const h = harness({ config: {}, env: { PLAN_GATING_ENFORCED: "true" } });
    expect((await call(h, "PATCH", "/spaces/space-1/product-config", { productConfig: { phone: { lines: 50 } } })).status).toBe(200);
  });
});

describe("shared Space computer settings", () => {
  it("maps size, bots at once and own computers onto plan usage", () => {
    expect(planUsageFromConfig({ productConfig: { computer: { profile: "standard-2", accounts: 3, dedicatedProjects: ["a", "b", "a"] } } }))
      .toEqual({ sandboxProfile: "standard-2", computerAccounts: 3, dedicatedComputers: 2 });
  });
  it("a Simple plan cannot add bots at once or give a project its own computer", () => {
    const gate = gateSettingsChange(sub(), {}, { productConfig: { computer: { accounts: 2, dedicatedProjects: ["p1"] } } });
    expect(gate.ok).toBe(false);
    expect(gate.violations.map((v) => v.key).sort()).toEqual(["computerAccounts", "dedicatedComputers"]);
    expect(gate.upgradeTo).toBe("C");
  });
  it("rejects malformed settings and computers too small for the bots", () => {
    expect(computerSettingsError(undefined)).toBeNull();
    expect(computerSettingsError({ profile: "standard-2", accounts: 4, dedicatedProjects: ["p1"] })).toBeNull();
    expect(computerSettingsError({ profile: "lite", accounts: 2 })).toMatch(/lite computer can run 1 bot at once/);
    expect(computerSettingsError({ profile: "giant" })).toMatch(/profile/);
    expect(computerSettingsError({ accounts: 1.5 })).toMatch(/whole number/);
    expect(computerSettingsError({ dedicatedProjects: ["../x"] })).toMatch(/project ids/);
    expect(computerSettingsError({ ram: 9 })).toMatch(/Unsupported/);
  });
});
