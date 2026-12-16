// D18.M3.4 (T0-17): the delivery reconciler runs in apply mode from a 15-minute cron and logs one
// summary line per sweep. Abandoned claims are relabelled; the outcome stays attempt_ambiguous.
import { describe, expect, it, vi } from "vitest";
import worker, { type NotificationsEnv } from "./index.js";

function fakeDb() {
  const claims = [{ tenant_id: "tenant-a", notification_id: "op-stuck", channel: "email", provider: "resend", failure_code: "dispatch_in_progress" as string | null }];
  const updates: string[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(..._args: unknown[]) {
          return {
            async all() {
              if (sql.includes("SELECT tenant_id, notification_id")) {
                return { results: claims.filter((c) => c.failure_code === "dispatch_in_progress").map(({ failure_code: _f, ...rest }) => rest) };
              }
              return { results: [] };
            },
            async first() {
              return { n: claims.length };
            },
            async run() {
              if (sql.includes("UPDATE notification_delivery_attempts")) {
                updates.push(sql);
                for (const c of claims) if (c.failure_code === "dispatch_in_progress") c.failure_code = "dispatch_abandoned";
                return { success: true, meta: { changes: 1 } };
              }
              return { success: true, meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };
  return { db: db as unknown as D1Database, claims, updates };
}

describe("D18.M3.4 reconciler cron", () => {
  it("T0-17: the scheduled sweep applies (not dry-run) and logs a summary", async () => {
    const fixture = fakeDb();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    const env = { PLATFORM_DB: fixture.db } as unknown as NotificationsEnv;
    await worker.scheduled!({ cron: "*/15 * * * *", scheduledTime: Date.now(), noRetry: () => undefined } as never, env, {
      waitUntil: (p: Promise<unknown>) => { waits.push(p); },
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext);
    await Promise.all(waits);
    expect(fixture.updates.length).toBe(1);
    expect(fixture.claims[0]?.failure_code).toBe("dispatch_abandoned");
    const summary = log.mock.calls.map((c) => String(c[0])).find((line) => line.includes("notification_delivery_reconcile"));
    expect(summary).toBeDefined();
    expect(JSON.parse(summary!)).toMatchObject({ dry_run: false, scanned: 1, abandoned: 1 });
    log.mockRestore();
    warn.mockRestore();
  });
});
