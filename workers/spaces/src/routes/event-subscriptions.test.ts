// D20.M2.1 (T0-6, T0-7): the subscription API on the real webhook tables.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { createSubscription, deleteSubscription, listSubscriptions, rotateSubscriptionSecret } from "./event-subscriptions.js";

const migrations = ["0016_webhook_subscriptions", "0364_event_subscriptions"]
  .map((name) => readFileSync(fileURLToPath(new URL(`../../../../infra/migrations/${name}.sql`, import.meta.url)), "utf8"));

function setup(plan = "growth") {
  const d1 = createFakeD1([...migrations, "CREATE TABLE orgs (id TEXT PRIMARY KEY, plan_tier TEXT)",
    "CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, created_by TEXT)", "CREATE TABLE products(id TEXT PRIMARY KEY,tenant_id TEXT); CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,email TEXT,email_verified_at TEXT,suspended_at TEXT,deleted_at TEXT,PRIMARY KEY(product_space_id,end_user_id)); CREATE TABLE product_user_subscriptions(product_id TEXT,end_user_id TEXT,plan_tier TEXT,status TEXT,current_period_end TEXT);", "CREATE TABLE projects (id TEXT PRIMARY KEY, space_id TEXT)"]);
  d1.db.exec(`INSERT INTO orgs VALUES ('t','${plan}'); INSERT INTO spaces(id,tenant_id) VALUES ('s','t'); INSERT INTO projects VALUES ('p','s')`);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] }))));
  return { d1, scope: { db: d1 as unknown as D1Database, platformSecret: "k", spaceId: "s", tenantId: "t", userId: "u" } };
}

const input = { url: "https://hooks.example.com/x", events: ["run.completed"], project_id: "p" };

describe("event subscriptions API", () => {
  it("shows the secret once, stores it sealed, rotates it and deletes", async () => {
    const { d1, scope } = setup();
    const created = await createSubscription(scope, input);
    expect(created.status).toBe(201);
    const { id, secret } = created.body as { id: string; secret: string };
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(JSON.stringify(d1.db.prepare("SELECT * FROM webhook_subscriptions").all())).not.toContain(secret);
    const listed = await listSubscriptions(scope);
    expect(JSON.stringify(listed.body)).not.toContain("whsec_");
    expect(listed.body.data).toEqual([expect.objectContaining({ id, events: ["run.completed"], project_id: "p", enabled: true })]);
    const rotated = await rotateSubscriptionSecret(scope, id);
    expect(rotated.body.secret).not.toBe(secret);
    expect(d1.db.prepare("SELECT previous_secret IS NOT NULL AS kept FROM webhook_subscriptions").get()).toEqual({ kept: 1 });
    expect((await rotateSubscriptionSecret({ ...scope, tenantId: "other" }, id)).status).toBe(404);
    expect((await deleteSubscription({ ...scope, spaceId: "other" }, id)).status).toBe(404);
    expect((await deleteSubscription(scope, id)).status).toBe(200);
  });

  it("refuses private or plain addresses, unknown events, foreign projects and plans without webhooks", async () => {
    const { scope } = setup();
    for (const url of ["http://example.com", "https://127.0.0.1/x", "https://169.254.169.254/x"]) {
      expect((await createSubscription(scope, { ...input, url })).status).toBe(400);
    }
    expect((await createSubscription(scope, { ...input, events: ["chat.message"] })).status).toBe(400);
    expect((await createSubscription(scope, { ...input, project_id: "nope" })).status).toBe(404);
    expect((await createSubscription(setup("free").scope, input)).status).toBe(403);
  });
});
