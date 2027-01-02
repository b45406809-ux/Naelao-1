// 11.G1 / 11.G8: a paid upgrade never applies without payment, saved alert thresholds, and the admin gate on own-key routes.
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import worker from "./index.js";
import { readPlanSubscription } from "./routes/space-plan.js";

const secret = "plan-billing-secret";
const subscription = { classId: "personal_assistant", level: "B", markupPct: 0, status: "active", cycleStart: "2026-11-01T00:00:00Z", cycleEnd: "2026-12-01T00:00:00Z" };
function harness(env: Record<string, unknown> = {}, plan = "growth") {
  const d1 = createFakeD1([
    `CREATE TABLE spaces(id TEXT,tenant_id TEXT,product_id TEXT,status TEXT DEFAULT 'active',config_json TEXT,updated_at TEXT,name TEXT,spacetype_id TEXT,created_by TEXT)`,
    `CREATE TABLE products(id TEXT,tenant_id TEXT)`,
    `CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT)`,
    `CREATE TABLE space_members(space_id TEXT,tenant_id TEXT,end_user_id TEXT,role TEXT,suspended_at TEXT)`,
    `CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,erasure_started_at TEXT,deleted_at TEXT)`,
    `CREATE TABLE orgs(id TEXT,plan_tier TEXT)`,
    `CREATE TABLE audit_log(id TEXT,tenant_id TEXT,actor_id TEXT,actor_type TEXT,event_type TEXT,resource_type TEXT,resource_id TEXT,event_data TEXT,created_at TEXT)`,
  ]);
  d1.db.prepare("INSERT INTO spaces(id,tenant_id,config_json) VALUES('s1','t1',?)").run(JSON.stringify({ productConfig: { planSubscription: subscription } }));
  d1.db.exec("INSERT INTO space_members VALUES('s1','t1','adm','admin',NULL),('s1','t1','mem','member',NULL)");
  d1.db.prepare("INSERT INTO orgs VALUES('t1',?)").run(plan);
  const call = async (method: string, path: string, body?: unknown, role = "owner", user = "u1") => worker.fetch(new Request(`https://spaces.test/spaces/s1/${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-role": role, "x-naelao-user-id": user, "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
  }), { PLATFORM_DB: d1, PLATFORM_SECRET: secret, ENVIRONMENT: "test", ...env } as never, {} as never);
  const config = () => JSON.parse((d1.db.prepare("SELECT config_json FROM spaces").get() as { config_json: string }).config_json);
  return { call, config };
}

describe("plan changes without payment", () => {
  it("never applies a paid upgrade, even with self-serve on", async () => {
    const h = harness({ PLAN_CHANGE_SELF_SERVE_ENABLED: "true" });
    const res = await h.call("POST", "plan/change", { to: "C" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error_code: "plan_change_requires_checkout" });
    expect(readPlanSubscription(h.config())!.level).toBe("B");
  });
});

describe("saved usage alert thresholds", () => {
  it("defaults to 80 and 100, and only an admin changes them", async () => {
    const h = harness();
    expect(await (await h.call("GET", "plan")).json()).toMatchObject({ alert_thresholds: [80, 100] });
    expect((await h.call("PUT", "plan/alerts", { thresholds: [50] }, "product_end_user", "mem")).status).toBe(403);
    expect((await h.call("PUT", "plan/alerts", { thresholds: [50] }, "member")).status).toBe(403);
    expect((await h.call("PUT", "plan/alerts", { thresholds: [70] })).status).toBe(400);
    expect((await h.call("PUT", "plan/alerts", { thresholds: [100, 50] }, "product_end_user", "adm")).status).toBe(200);
    expect(await (await h.call("GET", "plan", undefined, "product_end_user", "mem")).json()).toMatchObject({ alert_thresholds: [50, 100] });
    expect((await h.call("PUT", "plan/alerts", { thresholds: [] })).status).toBe(200);
    expect(await (await h.call("GET", "plan")).json()).toMatchObject({ alert_thresholds: [] });
  });
});

describe("own OpenRouter key routes need a Space admin", () => {
  const routes: Array<[string, string]> = [["PUT", "llm-byok"], ["POST", "llm-byok/select"], ["POST", "llm-byok/remove"], ["DELETE", "llm-byok/openrouter"], ["PATCH", "model-config"]];
  it.each(routes)("refuses a member on %s %s", async (method, path) => {
    expect((await harness().call(method, path, { use_own_openrouter_key: true }, "product_end_user", "mem")).status).toBe(403);
  });
  it.each(routes)("lets an admin through on %s %s", async (method, path) => {
    expect((await harness().call(method, path, { use_own_openrouter_key: true }, "product_end_user", "adm")).status).not.toBe(403);
  });
});

describe("saving a model the plan does not include", () => {
  it("refuses it on Free and names the plan that has it", async () => {
    const h = harness({ CREDIT_LIMITS_ENABLED: "true" }, "free");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [{ id: "anthropic/claude-sonnet-5.5", pricing: { prompt: "0.000002", completion: "0.00001" }, supported_parameters: ["tools"] }] })));
    try {
      const res = await h.call("PATCH", "model-config", { model: "openrouter/anthropic/claude-sonnet-5.5" });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error_code: "model_not_in_plan", upgrade_to: "growth", message: "This model isn't in the Free plan. It is included from the Growth plan." });
    } finally { vi.unstubAllGlobals(); }
  });
});

