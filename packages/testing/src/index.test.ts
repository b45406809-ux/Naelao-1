import { afterEach, describe, expect, it, vi } from "vitest";
import { createSqliteD1, InMemoryKV, InMemoryQueue } from "./index.js";

afterEach(() => vi.restoreAllMocks());

describe("shared test doubles", () => {
  it("runs D1 statements against real SQLite, so bad SQL fails instead of returning zero changes", async () => {
    const db = createSqliteD1();
    db.exec("CREATE TABLE sessions (id TEXT, tenant_id TEXT, status TEXT)");
    db.exec("INSERT INTO sessions VALUES ('s1', 'tenant-a', 'active')");
    const result = await db.prepare("UPDATE sessions SET status = ? WHERE id = ? AND tenant_id = ?").bind("closed", "s1", "tenant-a").run();
    expect(result.meta.changes).toBe(1);
    await expect(db.prepare("UPDATE sesions SET status = ?").bind("x").run()).rejects.toThrow();
    db.close();
  });

  it("expires KV entries exactly at their TTL boundary", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const kv = new InMemoryKV();
    await kv.put("short", "value", { expirationTtl: 1 });
    now.mockReturnValue(2_000);
    await expect(kv.get("short")).resolves.toBeNull();
  });

  it("keeps queue send order and returns compatible bindings", async () => {
    const queue = new InMemoryQueue();
    await queue.send({ id: 1 });
    await queue.send({ id: 2 });
    expect(queue.asQueue()).toBe(queue);
    expect(queue.messages).toEqual([{ id: 1 }, { id: 2 }]);
  });
});
