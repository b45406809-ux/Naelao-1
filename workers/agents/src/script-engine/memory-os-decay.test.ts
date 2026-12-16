import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { initMemorySchema, runMemoryMaintenance } from "./memory-os.js";

// D05.8.5: decay is exponential per whole day since the last decay, never compounds across passes
// over the same interval, and owner-taught facts (kind = 'fact') do not decay at all.
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function setup(start: number) {
  const storage = createDOStorage();
  initMemorySchema(storage.sql);
  const insert = (id: string, kind: "fact" | "learned") => storage.sql.exec(
    `INSERT INTO structured_facts (id, user_id, entity, relation, attribute, trust_score, decay_rate, last_used, updated_at, kind)
     VALUES (?, '', ?, 'is', 'x', 1.0, 0.05, ?, ?, ?)`,
    id, `entity-${id}`, start, start, kind,
  );
  const trust = (id: string) => (storage.sql.exec(`SELECT trust_score FROM structured_facts WHERE id = ?`, id).toArray()[0] as { trust_score: number } | undefined)?.trust_score;
  return { storage, insert, trust };
}

describe("memory decay", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("decays a learned fact by (1-d)^days after 30 hourly passes without compounding", async () => {
    const start = Date.UTC(2026, 0, 1);
    const { storage, insert, trust } = setup(start);
    insert("learned", "learned");
    const opts = { sql: storage.sql, spaceId: "space" };
    for (let hour = 1; hour < 30 * 24; hour += 1) {
      vi.setSystemTime(start + hour * HOUR);
      await runMemoryMaintenance(opts);
    }
    // Full elapsed days at the final pass (29 days and 23 hours) is 29.
    expect(Math.abs((trust("learned") ?? NaN) - Math.pow(0.95, 29))).toBeLessThan(1e-9);
  });

  it("never decays owner-taught facts", async () => {
    const start = Date.UTC(2026, 0, 1);
    const { storage, insert, trust } = setup(start);
    insert("taught", "fact");
    vi.setSystemTime(start + 30 * DAY);
    await runMemoryMaintenance({ sql: storage.sql, spaceId: "space" });
    expect(trust("taught")).toBe(1);
  });

  it("applies no negative ticks when the clock moves backwards", async () => {
    const start = Date.UTC(2026, 0, 1);
    const { storage, insert, trust } = setup(start);
    insert("skew", "learned");
    vi.setSystemTime(start + 3 * DAY);
    await runMemoryMaintenance({ sql: storage.sql, spaceId: "space" });
    const afterForward = trust("skew") ?? NaN;
    vi.setSystemTime(start + 1 * DAY);
    await runMemoryMaintenance({ sql: storage.sql, spaceId: "space" });
    expect(trust("skew")).toBe(afterForward);
    expect(trust("skew") ?? NaN).toBeLessThanOrEqual(1);
  });

  it("uses calendar days across a leap day", async () => {
    const start = Date.UTC(2028, 1, 28);
    const { storage, insert, trust } = setup(start);
    insert("leap", "learned");
    vi.setSystemTime(start + 2 * DAY);
    await runMemoryMaintenance({ sql: storage.sql, spaceId: "space" });
    expect(Math.abs((trust("leap") ?? NaN) - Math.pow(0.95, 2))).toBeLessThan(1e-9);
  });

  it("adds the decay columns to an existing structured_facts table idempotently", () => {
    const storage = createDOStorage();
    storage.sql.exec(`CREATE TABLE structured_facts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT '', entity TEXT NOT NULL, relation TEXT NOT NULL, attribute TEXT NOT NULL, trust_score REAL NOT NULL DEFAULT 1.0, decay_rate REAL NOT NULL DEFAULT 0.05, last_used INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`);
    initMemorySchema(storage.sql);
    initMemorySchema(storage.sql);
    const columns = (storage.sql.exec(`PRAGMA table_info(structured_facts)`).toArray() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["kind", "last_decayed_at"]));
  });
});
