import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { OUTBOX_SCHEMA, seedOutboxRow } from "./state-machines/outbox-test-helpers.js";
import { classifyAuthEmailOutboxRow, reconcileProductAuthEmailOutbox } from "./product-auth-email-reconciler.js";

const old = "2026-01-01 00:00:00";
async function harness() {
  const fake = createFakeD1(OUTBOX_SCHEMA);
  await seedOutboxRow(fake, "stuck-409", { attempts: 3, lastError: "notification_http_409" });
  await seedOutboxRow(fake, "exhausted", { attempts: 12 });
  await seedOutboxRow(fake, "exhausted-expired-lease", { attempts: 12, status: "sending", leaseUntil: "2026-01-01 00:00:00" });
  await seedOutboxRow(fake, "stale", { attempts: 2, createdAt: old, lastError: "notification_http_502" });
  await seedOutboxRow(fake, "fresh-retrying", { attempts: 2, lastError: "notification_http_502" });
  await seedOutboxRow(fake, "high-attempts", { attempts: 8, lastError: "notification_http_502" });
  await seedOutboxRow(fake, "live-lease", { attempts: 12, status: "sending", leaseUntil: "2999-01-01 00:00:00" });
  await seedOutboxRow(fake, "done", { status: "accepted", createdAt: old });
  return fake;
}
const statuses = (fake: Awaited<ReturnType<typeof harness>>) =>
  Object.fromEntries((fake.db.prepare("SELECT operation_id,status FROM product_auth_email_outbox").all() as Array<{ operation_id: string; status: string }>).map((r) => [r.operation_id, r.status]));

describe("product auth email outbox reconciler (D-021)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("dry run reports ids/reasons and changes nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = await harness();
    const before = statuses(fake);
    const report = await reconcileProductAuthEmailOutbox(fake);
    expect(report.dry_run).toBe(true);
    expect(report.terminalize.map((r) => [r.operation_id, r.reason]).sort()).toEqual([
      ["exhausted", "attempts_exhausted"], ["exhausted-expired-lease", "attempts_exhausted"],
      ["stale", "stale"], ["stuck-409", "non_retryable_error"],
    ]);
    expect(report.counts).toEqual({ non_retryable_error: 1, attempts_exhausted: 2, stale: 1 });
    expect(report.high_attempts.map((r) => r.operation_id)).toContain("high-attempts");
    expect(statuses(fake)).toEqual(before);
  });

  it("apply marks only unfinishable rows failed, keeps the original error code, spares live leases and accepted rows", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = await harness();
    const report = await reconcileProductAuthEmailOutbox(fake, { dryRun: false });
    expect(report.terminalize).toHaveLength(4);
    expect(statuses(fake)).toEqual({
      "stuck-409": "failed", exhausted: "failed", "exhausted-expired-lease": "failed", stale: "failed",
      "fresh-retrying": "pending", "high-attempts": "pending", "live-lease": "sending", done: "accepted",
    });
    expect(fake.db.prepare("SELECT last_error_code FROM product_auth_email_outbox WHERE operation_id='stuck-409'").get()).toEqual({ last_error_code: "notification_http_409" });
    expect(fake.db.prepare("SELECT last_error_code FROM product_auth_email_outbox WHERE operation_id='exhausted'").get()).toEqual({ last_error_code: "reconciled_attempts_exhausted" });
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("product_auth_email_outbox_reconciled"))).toHaveLength(4);
    // idempotent: second apply finds nothing left to terminalize
    expect((await reconcileProductAuthEmailOutbox(fake, { dryRun: false })).terminalize).toEqual([]);
  });

  it("scopes to one tenant when asked", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = await harness();
    await seedOutboxRow(fake, "other-tenant", { attempts: 12, tenant: "tenant-b" });
    const report = await reconcileProductAuthEmailOutbox(fake, { tenantId: "tenant-b" });
    expect(report.terminalize.map((r) => r.operation_id)).toEqual(["other-tenant"]);
  });

  it("classification is pure", () => {
    expect(classifyAuthEmailOutboxRow({ status: "accepted", attempt_count: 99, last_error_code: null, age_hours: 999, lease_expired: 0 }, 48)).toBeNull();
    expect(classifyAuthEmailOutboxRow({ status: "sending", attempt_count: 99, last_error_code: null, age_hours: 999, lease_expired: 0 }, 48)).toBeNull();
  });
});
