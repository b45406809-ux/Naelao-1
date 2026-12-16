// D20.M1.1 (T0-1..T0-3): one idempotency helper for inbound webhooks and client-keyed mutations.
// An in-memory store with atomic lock semantics stands in for the D1 table in these tests.
import { describe, expect, it } from "vitest";
import { D1IdempotencyStore, withIdempotency, type IdempotencyRecord, type IdempotencyStore } from "../../packages/idempotency/src/index";

class MemoryStore implements IdempotencyStore {
  private rows = new Map<string, IdempotencyRecord & { locked?: boolean }>();
  private id(key: string, tenant: string) { return `${tenant}\u0000${key}`; }
  async check(key: string, tenant: string): Promise<IdempotencyRecord | null> {
    return this.rows.get(this.id(key, tenant)) ?? null;
  }
  async lock(key: string, tenant: string, _ttl: number, options: { requestHash?: string } = {}): Promise<boolean> {
    const id = this.id(key, tenant);
    const current = this.rows.get(id);
    // Acquire when absent or when the previous execution failed (the D1 path replaces failed rows).
    if (current && current.status !== "failed") return false;
    this.rows.set(id, {
      key, tenant_id: tenant, status: "pending", response_body: null, response_status: null,
      created_at: "now", expires_at: "later", request_hash: options.requestHash, locked: true,
    });
    return true;
  }
  async complete(key: string, tenant: string, status: number, body: string): Promise<void> {
    const row = this.rows.get(this.id(key, tenant))!;
    this.rows.set(this.id(key, tenant), { ...row, status: "completed", response_status: status, response_body: body, locked: false });
  }
  async fail(key: string, tenant: string, error: string): Promise<void> {
    const row = this.rows.get(this.id(key, tenant))!;
    this.rows.set(this.id(key, tenant), { ...row, status: "failed", response_body: error, locked: false });
  }
}

const slow = (value: number) => async () => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { status: 200, body: { value } };
};

describe("D20.M1.1 shared idempotency helper", () => {
  it("T0-1: 100 concurrent requests with one key run the effect once", async () => {
    const store = new MemoryStore();
    let effects = 0;
    const execute = async () => { effects += 1; return slow(1)(); };
    const results = await Promise.allSettled(
      Array.from({ length: 100 }, () => withIdempotency(store, "webhook-evt-1", "tenant-a", 300, execute)),
    );
    expect(effects).toBe(1);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const result of fulfilled) if (result.status === "fulfilled") expect(result.value.body).toEqual({ value: 1 });
  });

  it("T0-2: when the effect throws, the key is released and a retry runs the effect", async () => {
    const store = new MemoryStore();
    let attempts = 0;
    const execute = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("provider_timeout");
      return { status: 200, body: { ok: true } };
    };
    await expect(withIdempotency(store, "k", "tenant-a", 300, execute)).rejects.toThrow("provider_timeout");
    await expect(withIdempotency(store, "k", "tenant-a", 300, execute)).resolves.toMatchObject({ status: 200, fromCache: false });
    expect(attempts).toBe(2);
  });

  it("T0-2b: the D1 lock replaces a failed row, not only an expired one", async () => {
    const statements: string[] = [];
    const db = {
      prepare(sql: string) {
        statements.push(sql);
        return { bind() { return { async run() { return { meta: { changes: 1 } }; }, async first() { return null; } }; } };
      },
    };
    await new D1IdempotencyStore(db as never).lock("k", "tenant-a", 300);
    expect(statements[0]).toContain("idempotency_keys.status = 'failed'");
  });

  it("T0-3: the same caller key in two tenants is two independent operations", async () => {
    const store = new MemoryStore();
    let effects = 0;
    const execute = async () => { effects += 1; return { status: 200, body: { effects } }; };
    await withIdempotency(store, "shared-key", "tenant-a", 300, execute);
    await withIdempotency(store, "shared-key", "tenant-b", 300, execute);
    expect(effects).toBe(2);
  });

  it("a completed key replays the stored response without running the effect again", async () => {
    const store = new MemoryStore();
    let effects = 0;
    const execute = async () => { effects += 1; return { status: 201, body: { id: "x" } }; };
    await withIdempotency(store, "k2", "tenant-a", 300, execute);
    const replay = await withIdempotency(store, "k2", "tenant-a", 300, execute);
    expect(effects).toBe(1);
    expect(replay).toMatchObject({ status: 201, body: { id: "x" }, fromCache: true });
  });
});
