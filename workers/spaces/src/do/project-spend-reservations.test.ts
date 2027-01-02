import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite";
import { SpaceDO } from "./SpaceDO.js";

describe("SpaceDO project model-cost reservations", () => {
  it("adjusts a settled project charge once within its original reservation ceiling", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "p", "s", "Test", 100);
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/projects/p/spend", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    expect((await post({ action: "reserve", reservation_id: "run-price:1", run_id: "run-price", credits: 40 })).status).toBe(200);
    expect((await post({ action: "settle_run", run_id: "run-price", credits: 10 })).status).toBe(200);

    expect((await post({ action: "adjust_settlement", run_id: "run-price", adjustment_id: "deferred-price:run-price", credits: 24 })).status).toBe(200);
    expect(await (await post({ action: "adjust_settlement", run_id: "run-price", adjustment_id: "deferred-price:run-price", credits: 24 })).json())
      .toMatchObject({ adjusted: true, deduplicated: true, credits: 24, spent_today: 24 });
    expect((await post({ action: "adjust_settlement", run_id: "run-price", adjustment_id: "deferred-price:run-price", credits: 30 })).status).toBe(409);
    expect((await post({ action: "adjust_settlement", run_id: "run-price", adjustment_id: "over-cap-adjustment", credits: 41 })).status).toBe(409);
    expect(storage.sql.exec<{ credits: number }>("SELECT credits FROM project_spend WHERE project_id='p'").toArray()).toEqual([{ credits: 24 }]);
    expect(storage.sql.exec<{ actual_credits: number }>("SELECT actual_credits FROM project_spend_run_settlements WHERE run_id='run-price'").toArray())
      .toEqual([{ actual_credits: 24 }]);
  });

  it("reserves atomically against actual plus concurrent holds and settles once at actual cost", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "p", "s", "Test", 100);
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/projects/p/spend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

    const first = await post({ action: "reserve", reservation_id: "run-a:1", run_id: "run-a", credits: 60 });
    expect(first.status).toBe(200);
    expect((await post({ action: "reserve", reservation_id: "run-a:1", run_id: "run-a", credits: 60 })).status).toBe(200);
    expect((await post({ action: "reserve", reservation_id: "run-b:1", run_id: "run-b", credits: 50 })).status).toBe(402);
    expect((await post({ action: "reserve", reservation_id: "run-b:1", run_id: "run-b", credits: 40 })).status).toBe(200);

    expect((await post({ action: "settle_run", run_id: "run-a", credits: 55 })).status).toBe(200);
    await expect((await post({ action: "settle_run", run_id: "run-a", credits: 55 })).json()).resolves.toMatchObject({ deduplicated: true, spent_today: 55 });
    const gate = await (await space.fetch(new Request("https://space/projects/p/spend"))).json() as { spent_today: number; reserved_today: number; capped: boolean };
    expect(gate).toMatchObject({ spent_today: 55, reserved_today: 40, capped: false });
    expect((await post({ action: "release_run", run_id: "run-b" })).status).toBe(200);
    const afterRelease = await (await space.fetch(new Request("https://space/projects/p/spend"))).json() as { spent_today: number; reserved_today: number };
    expect(afterRelease).toMatchObject({ spent_today: 55, reserved_today: 0 });
    expect((await post({ action: "settle_run", run_id: "run-a", credits: 999 })).status).toBe(200);
    expect(storage.sql.exec<{ credits: number }>("SELECT credits FROM project_spend WHERE project_id='p'").toArray()).toEqual([{ credits: 55 }]);
  });

  it("admits only five of ten parallel 20-credit runs at a 100-credit daily cap", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "p", "s", "Test", 100);
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => space.fetch(new Request("https://space/projects/p/spend", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reserve", reservation_id: `parallel:${index}`, run_id: `parallel-run:${index}`, credits: 20 }),
    }))));
    expect(results.filter((result) => result.status === 200)).toHaveLength(5);
    expect(results.filter((result) => result.status === 402)).toHaveLength(5);
    const gate = await (await space.fetch(new Request("https://space/projects/p/spend"))).json() as { spent_today: number; reserved_today: number; cap: number };
    expect(gate).toMatchObject({ spent_today: 0, reserved_today: 100, cap: 100 });
  });

  // Spec D10.M4.5 T0-29: allow_quota_overage is a plan-window setting; it must not bypass a bot's cap.
  it("refuses a reservation at the bot cap even when the caller claims quota overage", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "p", "s", "Test", 100);
    const reserve = (id: string, credits: number) => space.fetch(new Request("https://space/projects/p/spend", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reserve", reservation_id: id, run_id: `${id}-run`, credits, allow_quota_overage: true, overage: true }),
    }));
    expect((await reserve("fill", 100)).status).toBe(200);
    expect((await reserve("over", 1)).status).toBe(402);
  });

  it("does not draw more than the final 10 credits when 100 group callers race", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/host-bot/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "host-bot", "s", "Host", 10);
    const results = await Promise.all(Array.from({ length: 100 }, (_, index) => space.fetch(new Request("https://space/projects/host-bot/spend", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reserve", reservation_id: `group-race:${index}`, run_id: `group-run:${index}`, credits: 1 }),
    }))));

    expect(results.filter((result) => result.status === 200)).toHaveLength(10);
    expect(results.filter((result) => result.status === 402)).toHaveLength(90);
    const gate = await (await space.fetch(new Request("https://space/projects/host-bot/spend"))).json() as { reserved_today: number; cap: number };
    expect(gate).toMatchObject({ reserved_today: 10, cap: 10 });
  });

  it("sets the R-D10-5 default cap for newly created free bots while leaving paid bots uncapped", async () => {
    const create = async (tier: "free" | "growth", spaceId: string) => {
      const storage = createDOStorage();
      const platformDb = createFakeD1(["CREATE TABLE orgs(id TEXT PRIMARY KEY,plan_tier TEXT NOT NULL)", "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT,created_by TEXT)", "CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,email TEXT,email_verified_at TEXT,suspended_at TEXT,deleted_at TEXT,PRIMARY KEY(product_space_id,end_user_id)); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);"]);
      platformDb.db.prepare("INSERT INTO orgs(id,plan_tier) VALUES(?,?)").run(`org-${tier}`, tier);
      const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret", PLATFORM_DB: platformDb } as never);
      await space.fetch(new Request("https://space/projects/p/spend"));
      const response = await space.fetch(new Request("https://space/projects", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ space_id: spaceId, tenant_id: `org-${tier}`, name: "New bot", system_caller: true }) }));
      expect(response.status).toBe(201);
      return storage.sql.exec<{ daily_spend_cap_credits: number }>("SELECT daily_spend_cap_credits FROM projects WHERE name='New bot'").toArray()[0]!.daily_spend_cap_credits;
    };
    expect(await create("free", "space-free")).toBe(100);
    expect(await create("growth", "space-growth")).toBe(0);

    const storage = createDOStorage();
    const platformDb = createFakeD1(["CREATE TABLE orgs(id TEXT PRIMARY KEY,plan_tier TEXT NOT NULL)", "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT,created_by TEXT)", "CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,email TEXT,email_verified_at TEXT,suspended_at TEXT,deleted_at TEXT,PRIMARY KEY(product_space_id,end_user_id)); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);"]);
    platformDb.db.prepare("INSERT INTO orgs(id,plan_tier) VALUES(?,?)").run("org-space-bot", "free");
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret", PLATFORM_DB: platformDb } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    const response = await space.fetch(new Request("https://space/projects/space-bot", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ space_id: "space-bot", tenant_id: "org-space-bot" }) }));
    expect(response.status).toBe(200);
    expect(storage.sql.exec<{ daily_spend_cap_credits: number }>("SELECT daily_spend_cap_credits FROM projects WHERE role='space'").toArray())
      .toEqual([{ daily_spend_cap_credits: 100 }]);
  });

  it("pins scheduled identity and authorization revision across retries, uncertain holds and settlement", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "p", "s", "Test", 100);
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/projects/p/spend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const identity = { service_identity_id: "scheduled_job:job-1", service_authorization_revision: "revision-a" };

    expect((await post({ action: "reserve", reservation_id: "run-1:1", run_id: "run-1", credits: 10, ...identity })).status).toBe(200);
    expect((await post({ action: "reserve", reservation_id: "run-1:1", run_id: "run-1", credits: 10, ...identity })).status).toBe(200);
    expect((await post({ action: "reserve", reservation_id: "run-1:1", run_id: "run-1", credits: 10,
      ...identity, service_authorization_revision: "revision-b" })).status).toBe(409);
    expect((await post({ action: "settle_reservation", reservation_id: "run-1:1", credits: 7,
      ...identity, service_authorization_revision: "revision-b" })).status).toBe(409);
    expect((await post({ action: "mark_uncertain", reservation_id: "run-1:1" })).status).toBe(200);
    expect((await post({ action: "reserve", reservation_id: "run-1:1", run_id: "run-1", credits: 10, ...identity })).status).toBe(200);

    expect((await post({ action: "settle_run", run_id: "run-1", credits: 7,
      ...identity, service_authorization_revision: "revision-b" })).status).toBe(409);
    expect((await post({ action: "settle_run", run_id: "run-1", credits: 7, ...identity })).status).toBe(200);
    expect((await post({ action: "settle_run", run_id: "run-1", credits: 7, ...identity })).status).toBe(200);
    expect((await post({ action: "settle_run", run_id: "run-1", credits: 7,
      ...identity, service_authorization_revision: "revision-b" })).status).toBe(409);
    expect(storage.sql.exec<{ service_identity_id: string; service_authorization_revision: string }>(
      "SELECT service_identity_id,service_authorization_revision FROM project_spend_reservations WHERE reservation_id='run-1:1'").toArray())
      .toEqual([{ service_identity_id: identity.service_identity_id, service_authorization_revision: identity.service_authorization_revision }]);
    expect(storage.sql.exec<{ service_identity_id: string; service_authorization_revision: string }>(
      "SELECT service_identity_id,service_authorization_revision FROM project_spend_run_settlements WHERE project_id='p' AND run_id='run-1'").toArray())
      .toEqual([{ service_identity_id: identity.service_identity_id, service_authorization_revision: identity.service_authorization_revision }]);
  });

  it("rejects malformed or incomplete scheduled attribution", async () => {
    const storage = createDOStorage();
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "reservation-test-secret" } as never);
    await space.fetch(new Request("https://space/projects/p/spend"));
    storage.sql.exec("INSERT INTO projects (id,space_id,name,daily_spend_cap_credits) VALUES (?,?,?,?)", "p", "s", "Test", 100);
    const post = (body: Record<string, unknown>) => space.fetch(new Request("https://space/projects/p/spend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect((await post({ action: "reserve", reservation_id: "r", run_id: "run", credits: 1,
      service_identity_id: "scheduled_job:job" })).status).toBe(400);
    expect((await post({ action: "reserve", reservation_id: "r", run_id: "run", credits: 1,
      service_identity_id: "interactive-user", service_authorization_revision: "r1" })).status).toBe(400);
  });
});
