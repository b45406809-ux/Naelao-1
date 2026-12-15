import { describe, expect, it } from "vitest";
import { DEFAULT_PLAN_CATALOG, type PlanClass } from "@naelao/billing-core";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim";
import worker from "./index.js";
import { SpaceTypeRegistryDO } from "./do/SpaceTypeRegistryDO.js";
import { loadOfferablePlanCatalog, loadPlanCatalog, loadPlanCatalogDetail, mergePlanCatalog } from "./plan-catalog.js";
import { initialPlanSubscription, readPlanSubscription, shellPlanProjection } from "./routes/space-plan.js";
import { blueprintProductConfig } from "../../../packages/agent-sdk/src/blueprint.js";

const secret = "plan-classes-test-secret";
const OPERATOR_ORG = "2201442e-6e71-404f-834b-6add4fe8d84b";

/** A five-plan class with free-form plan ids, built from the seed's personal assistant plans. */
function customClass(id = "studio_5"): PlanClass {
  const seed = DEFAULT_PLAN_CATALOG.personal_assistant!.plans;
  const ids = ["tiny", "small", "mid", "large", "huge"];
  const plans = [...seed, { ...seed[3]!, naelaoMonthlyUsd: 400, includedCredits: 40_000 }].slice(0, 5)
    .map((plan, i) => ({ ...plan, level: ids[i]!, name: `Plan ${ids[i]}` }));
  return { id, name: "Studio five", description: "Five plans", plans };
}

interface Row { id: string; revision: number; body_json: string; archived: number; updated_by: string | null; updated_at: string }
function fakeDb(config?: Record<string, unknown>) {
  const classes = new Map<string, Row>();
  const history: Array<{ id: string; revision: number; body_json: string; updated_by: string | null }> = [];
  const run = (query: string, args: unknown[]) => {
    if (query.startsWith("INSERT INTO plan_classes")) {
      const [id, revision, body, archivedOrBy, ...rest] = args as [string, number, string, unknown, unknown, unknown];
      const archiveForm = query.includes("VALUES (?, ?, ?, ?, ?, ?)");
      const prev = classes.get(id);
      classes.set(id, { id, revision, body_json: body, archived: archiveForm ? archivedOrBy as number : prev?.archived ?? 0,
        updated_by: (archiveForm ? rest[0] : archivedOrBy) as string | null, updated_at: "now" });
    } else if (query.startsWith("INSERT INTO plan_class_revisions")) {
      const [id, revision, body, by] = args as [string, number, string, string | null];
      history.push({ id, revision, body_json: body, updated_by: by });
    }
    return { meta: { changes: 1 } };
  };
  const statement = (query: string, args: unknown[] = []) => ({
    query, args,
    async first() {
      if (query.includes("FROM plan_classes WHERE id")) return classes.get(args[0] as string) ?? null;
      if (query.includes("FROM spaces WHERE id")) return { config_json: JSON.stringify(config ?? {}), id: "space-1" };
      if (query.includes("COUNT(*)")) return { n: 1 };
      return null;
    },
    async all() {
      if (query.includes("FROM plan_classes")) return { results: [...classes.values()] };
      if (query.includes("FROM plan_class_revisions")) return { results: history.filter((h) => h.id === args[0]).sort((a, b) => b.revision - a.revision).map((h) => ({ ...h, updated_at: "now" })) };
      return { results: [] };
    },
    async run() { return run(query, args); },
  });
  const db = {
    prepare(query: string) { const s = statement(query); return { ...s, bind: (...args: unknown[]) => statement(query, args) }; },
    async batch(stmts: Array<{ query: string; args: unknown[] }>) { return stmts.map((s) => run(s.query, s.args)); },
  } as unknown as D1Database;
  return { db, classes, history };
}

type Fake = ReturnType<typeof fakeDb>;
function env(fake: Fake, extra: Record<string, string> = {}) {
  return { PLATFORM_DB: fake.db, PLATFORM_SECRET: secret, PLATFORM_OPERATOR_ORG_IDS: OPERATOR_ORG, ENVIRONMENT: "test",
    NAELAO_CONFIG_KV: { async get() { return null; }, async put() {} }, ...extra };
}
async function call(e: ReturnType<typeof env>, method: string, path: string, body?: unknown, who: { tenant?: string; role?: string } = {}) {
  const tenant = who.tenant ?? OPERATOR_ORG;
  const token = await mintInternalToken(secret, tenant);
  return worker.fetch(new Request(`https://spaces.test${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-role": who.role ?? "owner", "x-naelao-user-id": "user-1", "x-naelao-internal-token": token },
  }), e as never, {} as never);
}

describe("platform plan-class operator API", () => {
  it("lists the seed classes for any authenticated caller and reports can_edit", async () => {
    const e = env(fakeDb());
    const operator = await (await call(e, "GET", "/platform/plan-classes")).json() as { classes: Array<{ id: string; source: string; revision: number; archived: boolean }>; can_edit: boolean };
    expect(operator.can_edit).toBe(true);
    expect(operator.classes.map((c) => c.id)).toEqual(Object.keys(DEFAULT_PLAN_CATALOG));
    expect(operator.classes[0]).toMatchObject({ source: "seed", revision: 0, archived: false });
    const other = await (await call(e, "GET", "/platform/plan-classes", undefined, { tenant: "some-other-org", role: "member" })).json() as { can_edit: boolean };
    expect(other.can_edit).toBe(false);
  });

  it("rejects calls without a valid internal token", async () => {
    const res = await worker.fetch(new Request("https://spaces.test/platform/plan-classes"), env(fakeDb()) as never, {} as never);
    expect(res.status).toBe(403);
  });

  it("gates editing: other org 403, operator org non-admin 403, operator admin 200, invalid class 400", async () => {
    const e = env(fakeDb());
    const cls = customClass();
    expect((await call(e, "PUT", "/platform/plan-classes/studio_5", cls, { tenant: "some-other-org", role: "owner" })).status).toBe(403);
    expect((await call(e, "PUT", "/platform/plan-classes/studio_5", cls, { role: "member" })).status).toBe(403);
    expect((await call(e, "PUT", "/platform/plan-classes/studio_5", cls, { role: "admin" })).status).toBe(200);
    const bad = await call(e, "PUT", "/platform/plan-classes/studio_5", { ...cls, plans: [] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error_code: "plan_class_invalid", errors: [expect.any(String)] });
    expect((await call(e, "PUT", "/platform/plan-classes/other_id", cls)).status).toBe(400);
  });

  it("denies editing everywhere when PLATFORM_OPERATOR_ORG_IDS is empty (dev)", async () => {
    const e = env(fakeDb(), { PLATFORM_OPERATOR_ORG_IDS: "" });
    expect((await call(e, "PUT", "/platform/plan-classes/studio_5", customClass())).status).toBe(403);
  });

  it("increments the revision, writes history, and shows the class as stored", async () => {
    const fake = fakeDb();
    const e = env(fake);
    expect(await (await call(e, "PUT", "/platform/plan-classes/studio_5", customClass())).json()).toMatchObject({ revision: 1, source: "stored", archived: false });
    const second = { ...customClass(), name: "Studio five v2" };
    expect(await (await call(e, "PUT", "/platform/plan-classes/studio_5", second)).json()).toMatchObject({ revision: 2, name: "Studio five v2" });
    const revisions = await (await call(e, "GET", "/platform/plan-classes/studio_5/revisions")).json() as { revisions: Array<{ revision: number; updated_by: string; body: { name: string } }> };
    expect(revisions.revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect(revisions.revisions[0]).toMatchObject({ updated_by: "user-1", body: { name: "Studio five v2" } });
    const list = await (await call(e, "GET", "/platform/plan-classes")).json() as { classes: Array<{ id: string; source: string; revision: number; plans: unknown[] }> };
    expect(list.classes.find((c) => c.id === "studio_5")).toMatchObject({ source: "stored", revision: 2 });
    expect(list.classes.find((c) => c.id === "studio_5")!.plans).toHaveLength(5);
  });

  it("archives and unarchives (operator only), bumping the revision, keeping the archive flag across edits", async () => {
    const fake = fakeDb();
    const e = env(fake);
    await call(e, "PUT", "/platform/plan-classes/studio_5", customClass());
    expect((await call(e, "POST", "/platform/plan-classes/studio_5/archive", {}, { tenant: "some-other-org" })).status).toBe(403);
    expect(await (await call(e, "POST", "/platform/plan-classes/studio_5/archive", {})).json()).toMatchObject({ archived: true, revision: 2 });
    expect(await (await call(e, "PUT", "/platform/plan-classes/studio_5", customClass())).json()).toMatchObject({ archived: true, revision: 3 });
    expect(await (await call(e, "POST", "/platform/plan-classes/studio_5/unarchive", {})).json()).toMatchObject({ archived: false, revision: 4 });
    expect((await call(e, "POST", "/platform/plan-classes/nope/archive", {})).status).toBe(404);
    // A seed class can be archived too: it becomes a stored row with the seed body.
    expect(await (await call(e, "POST", "/platform/plan-classes/developer/archive", {})).json()).toMatchObject({ archived: true, source: "stored", revision: 1 });
  });

  it("previews template billing with the builder/Naelao split, 400 on invalid, and refuses archived classes", async () => {
    const e = env(fakeDb());
    await call(e, "PUT", "/platform/plan-classes/studio_5", customClass());
    const ok = await call(e, "POST", "/platform/plan-classes/preview", { classId: "studio_5", shownPlans: ["small", "mid"], markupPct: 25, defaultPlan: "mid" }, { tenant: "some-other-org", role: "member" });
    expect(ok.status).toBe(200);
    const body = await ok.json() as { plan_class: { id: string }; offers: Array<{ level: string; naelaoMonthlyUsd: number; builderMonthlyUsd: number; retailMonthlyUsd: number; isDefault: boolean }> };
    expect(body.plan_class.id).toBe("studio_5");
    expect(body.offers.map((o) => o.level)).toEqual(["small", "mid"]);
    expect(body.offers[0]!.builderMonthlyUsd).toBeCloseTo(body.offers[0]!.naelaoMonthlyUsd * 0.25, 2);
    expect(body.offers[1]).toMatchObject({ isDefault: true });
    const bad = await call(e, "POST", "/platform/plan-classes/preview", { classId: "studio_5", shownPlans: ["A"], markupPct: 5 });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error_code: "template_billing_invalid" });
    await call(e, "POST", "/platform/plan-classes/studio_5/archive", {});
    expect((await call(e, "POST", "/platform/plan-classes/preview", { classId: "studio_5", shownPlans: ["small"], markupPct: 5 })).status).toBe(400);
  });
});

describe("plan catalog loader", () => {
  it("merges stored classes over the seed (stored wins) and skips invalid stored bodies", () => {
    const edited = { ...DEFAULT_PLAN_CATALOG.developer!, name: "Developer (edited)" };
    const merged = mergePlanCatalog([
      { id: "developer", revision: 2, body_json: JSON.stringify(edited), archived: 0, updated_by: null, updated_at: "x" },
      { id: "studio_5", revision: 1, body_json: JSON.stringify(customClass()), archived: 1, updated_by: null, updated_at: "x" },
      { id: "broken", revision: 1, body_json: JSON.stringify({ id: "broken", name: "x", plans: [] }), archived: 0, updated_by: null, updated_at: "x" },
      { id: "garbled", revision: 1, body_json: "{not json", archived: 0, updated_by: null, updated_at: "x" },
    ]);
    expect(merged.catalog.developer!.name).toBe("Developer (edited)");
    expect(merged.catalog.personal_assistant).toBe(DEFAULT_PLAN_CATALOG.personal_assistant);
    expect(merged.catalog.studio_5!.plans).toHaveLength(5);
    expect(merged.catalog.broken).toBeUndefined();
    expect(merged.rejected.map((r) => r.id).sort()).toEqual(["broken", "garbled"]);
    // Archived classes still resolve, but are not offered to new templates.
    expect(merged.offerable.studio_5).toBeUndefined();
    expect(merged.offerable.developer).toBeDefined();
  });

  it("caches for about 60 seconds, then rereads; invalid database falls back to the seed", async () => {
    const fake = fakeDb();
    const t0 = 1_000_000;
    expect(Object.keys((await loadPlanCatalogDetail({ PLATFORM_DB: fake.db }, t0)).catalog)).toEqual(Object.keys(DEFAULT_PLAN_CATALOG));
    fake.classes.set("studio_5", { id: "studio_5", revision: 1, body_json: JSON.stringify(customClass()), archived: 0, updated_by: null, updated_at: "x" });
    expect((await loadPlanCatalogDetail({ PLATFORM_DB: fake.db }, t0 + 30_000)).catalog.studio_5).toBeUndefined();
    expect((await loadPlanCatalogDetail({ PLATFORM_DB: fake.db }, t0 + 61_000)).catalog.studio_5).toBeDefined();
    const broken = { PLATFORM_DB: { prepare() { throw new Error("no such table"); } } as unknown as D1Database };
    expect(await loadPlanCatalog(broken)).toMatchObject({ personal_assistant: expect.anything() });
    expect(await loadOfferablePlanCatalog({})).toEqual((await loadPlanCatalogDetail({})).offerable);
  });
});

describe("a custom 5-plan class end to end", () => {
  const cls = customClass();
  const catalog = mergePlanCatalog([{ id: cls.id, revision: 1, body_json: JSON.stringify(cls), archived: 0, updated_by: null, updated_at: "x" }]).catalog;
  const billing = { classId: "studio_5", shownPlans: ["small", "mid", "large"], markupPct: 10, defaultPlan: "small" };

  it("builds the Space plan, shell projection and ignores A-D when plan ids come from the class", () => {
    expect(initialPlanSubscription(billing, new Date(), catalog)).toMatchObject({ classId: "studio_5", level: "small" });
    expect(initialPlanSubscription(billing, new Date())).toBeNull(); // the seed alone does not know the class
    const projection = shellPlanProjection(billing, catalog);
    expect(projection.plan_class?.id).toBe("studio_5");
    expect(projection.plan_offers?.map((o) => o.level)).toEqual(["small", "mid", "large"]);
    const sub = initialPlanSubscription(billing, new Date(), catalog)!;
    expect(readPlanSubscription({ productConfig: { planSubscription: { ...sub, level: "huge", pendingDowngradeTo: "mid" } } }, catalog)).toMatchObject({ level: "huge", pendingDowngradeTo: "mid" });
    expect(readPlanSubscription({ productConfig: { planSubscription: { ...sub, level: "A" } } }, catalog)).toBeNull();
  });

  it("serves GET /spaces/:id/plan for a Space on the custom class", async () => {
    const fake = fakeDb();
    fake.classes.set("studio_5", { id: "studio_5", revision: 1, body_json: JSON.stringify(cls), archived: 0, updated_by: null, updated_at: "x" });
    const now = Date.now();
    const sub = { classId: "studio_5", level: "mid", markupPct: 10, status: "active", shownPlans: ["small", "mid", "large"],
      cycleStart: new Date(now - 86_400_000).toISOString(), cycleEnd: new Date(now + 29 * 86_400_000).toISOString() };
    const db = fakeDb({ productConfig: { planSubscription: sub } });
    db.classes.set("studio_5", fake.classes.get("studio_5")!);
    const res = await call(env(db), "GET", "/spaces/space-1/plan");
    expect(res.status).toBe(200);
    const body = await res.json() as { plan: { level: string; class_id: string }; offers: Array<{ level: string }> };
    expect(body.plan).toMatchObject({ class_id: "studio_5", level: "mid" });
    expect(body.offers.map((o) => o.level)).toEqual(["small", "mid", "large"]);
  });
});

describe("template registration and SDK billing", () => {
  const register = (productConfig: unknown, db?: D1Database) => {
    const registry = new SpaceTypeRegistryDO({ storage: createDOStorage() } as never, (db ? { PLATFORM_DB: db } : {}) as never);
    return registry.fetch(new Request("https://registry/register", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ authorId: "naelao", manifest: { id: "billed", name: "Billed", description: "t", version: "1", marketplace: { priceUsdPerMonth: 0 }, productConfig } }) }));
  };

  it("accepts a stored custom class, and rejects an archived one for new templates", async () => {
    const fake = fakeDb();
    fake.classes.set("studio_5", { id: "studio_5", revision: 1, body_json: JSON.stringify(customClass()), archived: 0, updated_by: null, updated_at: "x" });
    const billing = { classId: "studio_5", shownPlans: ["small", "mid"], markupPct: 15 };
    expect((await register({ billing }, fake.db)).status).toBe(200);
    const archivedDb = fakeDb();
    archivedDb.classes.set("studio_5", { id: "studio_5", revision: 2, body_json: JSON.stringify(customClass()), archived: 1, updated_by: null, updated_at: "x" });
    const refused = await register({ billing }, archivedDb.db);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error_code: "template_billing_invalid" });
  });

  it("SDK blueprint billing becomes productConfig.billing on registration", async () => {
    const productConfig = blueprintProductConfig({ billing: { classId: "personal_assistant", shownPlans: ["A", "B"], markupPct: 30, defaultPlan: "B" } });
    expect(productConfig).toEqual({ billing: { classId: "personal_assistant", shownPlans: ["A", "B"], markupPct: 30, defaultPlan: "B" } });
    expect((await register(productConfig)).status).toBe(200);
    expect(blueprintProductConfig({})).toEqual({});
    expect(() => blueprintProductConfig({ billing: { classId: "personal_assistant", shownPlans: [], markupPct: 30 } })).toThrow("template_billing_shown_plans_invalid");
  });
});
