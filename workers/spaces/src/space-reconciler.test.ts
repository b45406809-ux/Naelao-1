import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { reconcileStuckSpaces } from "./space-reconciler.js";

const old = "2026-01-01 00:00:00";
const intent = (id: string, tenant = "tenant-a") => JSON.stringify({ type: "space_provision", spaceId: id, tenantId: tenant, spaceTypeId: "launchpad", spaceName: id, requestedAt: old, userId: "owner-a" });

function harness() {
  const fake = createFakeD1([
    `CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,status TEXT NOT NULL,created_by TEXT,created_at TEXT,updated_at TEXT)`,
    `CREATE TABLE products(id TEXT PRIMARY KEY)`,
    `CREATE TABLE space_provisioning_outbox (space_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
      sent_at TEXT, last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  ]);
  const add = (id: string, status: string, o: { updated?: string | null; outbox?: string | null; payload?: string; tenant?: string } = {}) => {
    fake.db.prepare("INSERT INTO spaces(id,tenant_id,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(id, o.tenant ?? "tenant-a", status, "owner-a", old, o.updated === undefined ? old : o.updated);
    if (o.outbox !== null) fake.db.prepare("INSERT INTO space_provisioning_outbox(space_id,tenant_id,payload_json,status) VALUES(?,?,?,?)")
      .run(id, o.tenant ?? "tenant-a", o.payload ?? intent(id, o.tenant), o.outbox ?? "sent");
  };
  add("err-ok", "error");
  add("prov-stale-sent", "provisioning");
  add("prov-pending", "provisioning", { outbox: "pending" });
  add("err-no-intent", "error", { outbox: null });
  add("err-bad-intent", "error", { payload: "{not json" });
  add("err-recent", "error", { updated: new Date().toISOString().replace("T", " ").slice(0, 19) });
  add("active-fine", "active");
  add("deleted", "deleted");
  add("product-like", "error");
  fake.db.exec("INSERT INTO products(id) VALUES('product-like')");
  add("other-tenant", "error", { tenant: "tenant-b" });
  return fake;
}
const status = (f: ReturnType<typeof harness>, id: string) => (f.db.prepare("SELECT status FROM spaces WHERE id=?").get(id) as { status: string }).status;

describe("stuck Space reconciler (D-022)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("dry run lists ids and sends/changes nothing (works without a queue)", async () => {
    const fake = harness();
    const report = await reconcileStuckSpaces(fake, undefined, { tenantId: "tenant-a" });
    expect(report.dry_run).toBe(true);
    expect(report.retry.sort()).toEqual(["err-ok", "prov-stale-sent"]);
    expect(report.skipped.sort((a, b) => a.space_id.localeCompare(b.space_id))).toEqual([
      { space_id: "err-bad-intent", reason: "invalid_saved_intent" },
      { space_id: "err-no-intent", reason: "no_saved_intent" },
      { space_id: "prov-pending", reason: "dispatcher_owned" },
    ]);
    expect(report.by_status).toEqual({ error: 3, provisioning: 2 });
    expect(status(fake, "err-ok")).toBe("error");
  });

  it("apply re-queues the saved intent for retryable Spaces only", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = harness();
    const send = vi.fn(async () => undefined);
    const report = await reconcileStuckSpaces(fake, { send }, { dryRun: false, tenantId: "tenant-a" });
    expect(report.retry.sort()).toEqual(["err-ok", "prov-stale-sent"]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(JSON.parse(intent("err-ok")));
    expect(status(fake, "err-ok")).toBe("provisioning");
    expect(status(fake, "err-no-intent")).toBe("error");
    expect(status(fake, "product-like")).toBe("error");
    expect(status(fake, "other-tenant")).toBe("error");
    // Re-running immediately finds nothing past the threshold among the retried Spaces.
    const again = await reconcileStuckSpaces(fake, { send }, { dryRun: false, tenantId: "tenant-a" });
    expect(again.retry).toEqual([]);
  });

  it("all-tenants scan includes other tenants; apply without a queue fails closed", async () => {
    const fake = harness();
    expect((await reconcileStuckSpaces(fake, undefined, { tenantId: null })).retry).toContain("other-tenant");
    await expect(reconcileStuckSpaces(fake, undefined, { dryRun: false })).rejects.toThrow("provisioning_unavailable");
  });

  it("a queue outage leaves the Space provisioning with a pending outbox for the dispatcher", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = harness();
    const send = vi.fn(async () => { throw new Error("queue down"); });
    await reconcileStuckSpaces(fake, { send }, { dryRun: false, tenantId: "tenant-a" });
    expect(status(fake, "err-ok")).toBe("provisioning");
    expect(fake.db.prepare("SELECT status,last_error FROM space_provisioning_outbox WHERE space_id='err-ok'").get()).toEqual({ status: "pending", last_error: "queue_send_failed" });
  });
});
