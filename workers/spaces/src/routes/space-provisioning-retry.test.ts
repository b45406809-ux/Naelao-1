import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import type { Env } from "../index.js";
import { registerSpaceProvisioningRetryRoute } from "./space-provisioning-retry.js";

const secret = "space-provisioning-retry-test-secret";
const payload = { type: "space_provision" as const, spaceId: "space-a", tenantId: "tenant-a", spaceTypeId: "launchpad", spaceName: "Test", requestedAt: "2026-11-30T00:00:00.000Z", userId: "owner-a" };

function harness(status = "error", withIntent = true, send = vi.fn(async () => undefined)) {
  const fakeDb = createFakeD1([
    `CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,status TEXT NOT NULL,created_by TEXT,updated_at TEXT);`,
  ]);
  fakeDb.db.exec(`INSERT INTO spaces(id,tenant_id,status,created_by) VALUES('space-a','tenant-a','${status}','owner-a')`);
  fakeDb.db.exec(`CREATE TABLE space_provisioning_outbox (
    space_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT, last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  if (withIntent) fakeDb.db.prepare("INSERT INTO space_provisioning_outbox(space_id,tenant_id,payload_json,status) VALUES(?,?,?,'sent')")
    .run("space-a", "tenant-a", JSON.stringify(payload));
  const app = new Hono<{ Bindings: Env }>();
  registerSpaceProvisioningRetryRoute(app);
  const env = { PLATFORM_SECRET: secret, PLATFORM_DB: fakeDb, PROVISION_QUEUE: { send } } as unknown as Env;
  return { app, env, fakeDb, send };
}

async function request(userId = "owner-a", role = "owner") {
  return new Request("https://spaces.test/spaces/space-a/provisioning/retry", {
    method: "POST",
    headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": userId, "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a") },
  });
}

describe("Space provisioning retry", () => {
  it("requeues the exact saved provisioning message for the recorded owner", async () => {
    const h = harness();
    const response = await h.app.fetch(await request(), h.env);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "retry_queued" });
    expect(h.send).toHaveBeenCalledWith(payload);
    expect(h.fakeDb.db.prepare("SELECT status FROM spaces WHERE id='space-a'").get()).toEqual({ status: "provisioning" });
    expect(h.fakeDb.db.prepare("SELECT status,last_error FROM space_provisioning_outbox WHERE space_id='space-a'").get()).toEqual({ status: "sent", last_error: null });
  });

  it("requires the owner/admin role or the verified original creator", async () => {
    const h = harness();
    const response = await h.app.fetch(await request("other-user", "member"), h.env);
    expect(response.status).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.fakeDb.db.prepare("SELECT status FROM spaces WHERE id='space-a'").get()).toEqual({ status: "error" });
  });

  it("does not retry active Spaces or recreate a missing provisioning intent", async () => {
    const active = harness("active");
    expect((await active.app.fetch(await request(), active.env)).status).toBe(409);
    expect(active.send).not.toHaveBeenCalled();

    const missing = harness("error", false);
    expect((await missing.app.fetch(await request(), missing.env)).status).toBe(409);
    expect(missing.send).not.toHaveBeenCalled();
    expect(missing.fakeDb.db.prepare("SELECT status FROM spaces WHERE id='space-a'").get()).toEqual({ status: "error" });
  });

  it("leaves a failed immediate queue send in the existing bounded retry outbox", async () => {
    const h = harness("error", true, vi.fn(async () => { throw new Error("queue unavailable"); }));
    const response = await h.app.fetch(await request(), h.env);
    expect(response.status).toBe(202);
    expect(h.fakeDb.db.prepare("SELECT status,last_error,attempt_count FROM space_provisioning_outbox WHERE space_id='space-a'").get())
      .toMatchObject({ status: "pending", last_error: "queue_send_failed", attempt_count: 1 });
  });
});
