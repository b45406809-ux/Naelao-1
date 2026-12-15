import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { reconcileDeliveryAttempts } from "./delivery-reconciler.js";

function harness() {
  const fake = createFakeD1([`CREATE TABLE notification_delivery_attempts (
    tenant_id TEXT NOT NULL, notification_id TEXT NOT NULL, channel TEXT NOT NULL, provider TEXT NOT NULL, outcome TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 1, queue_attempts INTEGER NOT NULL DEFAULT 1, failure_code TEXT,
    first_attempt_at TEXT, last_attempt_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (tenant_id,notification_id,channel,provider))`]);
  const add = (id: string, outcome: string, code: string | null, updated: string, tenant = "tenant-a") =>
    fake.db.prepare("INSERT INTO notification_delivery_attempts(tenant_id,notification_id,channel,provider,outcome,failure_code,updated_at) VALUES(?,?,?,?,?,?,?)")
      .run(tenant, id, "email", "cloudflare", outcome, code, updated);
  add("old-claim", "attempt_ambiguous", "dispatch_in_progress", "2026-01-01T00:00:00.000Z");
  add("fresh-claim", "attempt_ambiguous", "dispatch_in_progress", new Date().toISOString());
  add("old-ambiguous", "attempt_ambiguous", "provider_request_ambiguous", "2026-01-01T00:00:00.000Z");
  add("accepted", "provider_accepted", null, "2026-01-01T00:00:00.000Z");
  add("other-tenant", "attempt_ambiguous", "dispatch_in_progress", "2026-01-01T00:00:00.000Z", "tenant-b");
  return fake;
}
const code = (f: ReturnType<typeof harness>, id: string) => (f.db.prepare("SELECT failure_code,outcome FROM notification_delivery_attempts WHERE notification_id=?").get(id));

describe("delivery attempt reconciler", () => {
  afterEach(() => vi.restoreAllMocks());

  it("dry run reports abandoned claims only and mutates nothing", async () => {
    const fake = harness();
    const report = await reconcileDeliveryAttempts(fake, { tenantId: "tenant-a" });
    expect(report.dry_run).toBe(true);
    expect(report.abandoned.map((r) => r.notification_id)).toEqual(["old-claim"]);
    expect(report.ambiguous_total).toBe(3);
    expect(code(fake, "old-claim")).toEqual({ failure_code: "dispatch_in_progress", outcome: "attempt_ambiguous" });
  });

  it("apply relabels the stale claim, keeps outcome ambiguous, logs once, spares fresh claims and other tenants", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = harness();
    const report = await reconcileDeliveryAttempts(fake, { dryRun: false, tenantId: "tenant-a" });
    expect(report.abandoned).toHaveLength(1);
    expect(code(fake, "old-claim")).toEqual({ failure_code: "dispatch_abandoned", outcome: "attempt_ambiguous" });
    expect(code(fake, "fresh-claim")).toEqual({ failure_code: "dispatch_in_progress", outcome: "attempt_ambiguous" });
    expect(code(fake, "other-tenant")).toEqual({ failure_code: "dispatch_in_progress", outcome: "attempt_ambiguous" });
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("notification_dispatch_abandoned"))).toHaveLength(1);
    expect((await reconcileDeliveryAttempts(fake, { dryRun: false, tenantId: "tenant-a" })).abandoned).toEqual([]);
  });
});
