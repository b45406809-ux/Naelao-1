import { describe, expect, it } from "vitest";
import { createSqliteD1 } from "@naelao/testing";
import { D1IdempotencyStore, withIdempotency } from "@naelao/idempotency";

// D24.M7 idempotency: real SQLite (infra migrations applied) for lock expiry and concurrent same-key execution.

function setup() {
  const db = createSqliteD1();
  const store = new D1IdempotencyStore(db as unknown as D1Database);
  return { db, store };
}

describe("idempotency against real SQLite (D24-05)", () => {
  it("runs the body once when two callers race with the same key", async () => {
    const { db, store } = setup();
    let executions = 0;
    const execute = async () => {
      executions += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { status: 201, body: { id: "created-1" } };
    };

    const outcomes = await Promise.allSettled([
      withIdempotency(store, "key-race", "tenant-a", 60, execute),
      withIdempotency(store, "key-race", "tenant-a", 60, execute),
    ]);

    expect(executions).toBe(1);
    const fulfilled = outcomes.flatMap((o) => (o.status === "fulfilled" ? [o.value] : []));
    const rejected = outcomes.flatMap((o) => (o.status === "rejected" ? [String(o.reason)] : []));
    expect(fulfilled.filter((value) => !value.fromCache)).toHaveLength(1);
    expect(fulfilled.every((value) => value.body && (value.body as { id: string }).id === "created-1")).toBe(true);
    for (const message of rejected) expect(message).toMatch(/in progress/);
    db.close();
  });

  it("replaces a lock whose expiry has passed and does not return expired records", async () => {
    const { db, store } = setup();
    await expect(store.lock("key-expiry", "tenant-a", 60)).resolves.toBe(true);
    await expect(store.lock("key-expiry", "tenant-a", 60)).resolves.toBe(false);

    db.exec("UPDATE idempotency_keys SET expires_at = '2000-01-01T00:00:00.000Z'");

    await expect(store.check("key-expiry", "tenant-a")).resolves.toBeNull();
    await expect(store.lock("key-expiry", "tenant-a", 60)).resolves.toBe(true);
    db.close();
  });

  it("executes again after an expired completed record", async () => {
    const { db, store } = setup();
    let executions = 0;
    const execute = async () => {
      executions += 1;
      return { status: 200, body: { n: executions } };
    };
    await withIdempotency(store, "key-reuse", "tenant-a", 60, execute);
    db.exec("UPDATE idempotency_keys SET expires_at = '2000-01-01T00:00:00.000Z'");
    const second = await withIdempotency(store, "key-reuse", "tenant-a", 60, execute);
    expect(executions).toBe(2);
    expect(second.body).toEqual({ n: 2 });
    db.close();
  });
});
