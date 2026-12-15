import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { errorResponse, mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import type { Env } from "../index.js";
import { registerInternalReconcileRoutes } from "./internal-reconcile.js";
import { OUTBOX_SCHEMA, seedOutboxRow } from "../state-machines/outbox-test-helpers.js";

const secret = "reconcile-route-secret";
async function call(env: Env, path: string, body: unknown, tenant = "tenant-a", token?: string) {
  const app = new Hono<{ Bindings: Env }>();
  registerInternalReconcileRoutes(app);
  app.onError((err, c) => errorResponse(err, "test"));
  return app.fetch(new Request(`https://spaces.test${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenant,
      "x-naelao-internal-token": token ?? await mintInternalToken(secret, tenant) },
  }), env);
}

describe("internal reconcile routes", () => {
  it("rejects missing/forged internal tokens", async () => {
    const env = { PLATFORM_SECRET: secret } as unknown as Env;
    expect((await call(env, "/internal/reconcile/auth-email-outbox", {}, "tenant-a", "t=1,v1=bad")).status).toBe(403);
  });

  it("defaults to dry run; only dry_run:false mutates; all_tenants is platform-tenant only", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = createFakeD1(OUTBOX_SCHEMA);
    await seedOutboxRow(fake, "x", { attempts: 12 });
    await seedOutboxRow(fake, "y", { attempts: 12, tenant: "tenant-b" });
    const env = { PLATFORM_SECRET: secret, PLATFORM_DB: fake, NAELAO_DASHBOARD_TENANT_ID: "platform" } as unknown as Env;

    const dry = await call(env, "/internal/reconcile/auth-email-outbox", {});
    expect(dry.status).toBe(200);
    const dryBody = await dry.json() as { report: { dry_run: boolean; terminalize: unknown[] } };
    expect(dryBody.report.dry_run).toBe(true);
    expect(dryBody.report.terminalize).toHaveLength(1);
    expect((fake.db.prepare("SELECT status FROM product_auth_email_outbox WHERE operation_id='x'").get() as { status: string }).status).toBe("pending");

    expect((await call(env, "/internal/reconcile/auth-email-outbox", { all_tenants: true })).status).toBe(403);
    const applied = await call(env, "/internal/reconcile/auth-email-outbox", { dry_run: false, all_tenants: true }, "platform");
    expect(applied.status).toBe(200);
    expect(fake.db.prepare("SELECT operation_id,status FROM product_auth_email_outbox ORDER BY operation_id").all())
      .toEqual([{ operation_id: "x", status: "failed" }, { operation_id: "y", status: "failed" }]);
  });

  it("space apply needs the provisioning queue (503) but dry run does not", async () => {
    const fake = createFakeD1([
      `CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT,status TEXT,created_at TEXT,updated_at TEXT)`,
      `CREATE TABLE products(id TEXT PRIMARY KEY)`,
      `CREATE TABLE space_provisioning_outbox(space_id TEXT PRIMARY KEY,tenant_id TEXT,payload_json TEXT,status TEXT)`,
    ]);
    const env = { PLATFORM_SECRET: secret, PLATFORM_DB: fake } as unknown as Env;
    expect((await call(env, "/internal/reconcile/spaces", {})).status).toBe(200);
    expect((await call(env, "/internal/reconcile/spaces", { dry_run: false })).status).toBe(503);
  });
});
