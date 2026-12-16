import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as testing from "@naelao/testing";

// D24.M6.1 real-SQL D1: the test double runs real SQLite and applies infra/migrations.
// Ruling R-D24-1: InMemoryD1 is deleted once the SQLite-backed helper replaces it.

const createSqliteD1 = (testing as Record<string, unknown>)["createSqliteD1"] as
  | ((options?: { migrationsDir?: string }) => {
      prepare(sql: string): { bind(...p: unknown[]): unknown; run(): Promise<{ meta: { changes: number } }>; all<T = Record<string, unknown>>(): Promise<{ results: T[] }>; first<T = Record<string, unknown>>(): Promise<T | null> };
      exec(sql: string): unknown;
      batch(statements: unknown[]): Promise<unknown[]>;
      close(): void;
    })
  | undefined;

describe("real-SQL D1 test helper (D24-04)", () => {
  it("is exported and InMemoryD1 is deleted", () => {
    expect(typeof createSqliteD1).toBe("function");
    expect((testing as Record<string, unknown>)["InMemoryD1"]).toBeUndefined();
  });

  it("throws on invalid SQL instead of silently returning zero changes", async () => {
    const db = createSqliteD1!();
    await expect(db.prepare("UPDATE nonexistent_table SET x = 1").run()).rejects.toThrow();
    await expect(db.prepare("SELEC * FROM users").all()).rejects.toThrow();
    expect(() => db.exec("CREATE TABL broken (id TEXT)")).toThrow();
    db.close();
  });

  it("applies every infra migration so queries run against the real schema", async () => {
    const db = createSqliteD1!();
    const row = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind("users").first<{ name: string }>();
    expect(row).toEqual({ name: "users" });
    await expect(db.prepare("INSERT INTO users (id, email) VALUES (?, ?)").bind("u1", "a@example.invalid").run()).resolves.toMatchObject({ meta: { changes: 1 } });
    await expect(db.prepare("INSERT INTO users (id, email) VALUES (?, ?)").bind("u2", "a@example.invalid").run()).rejects.toThrow();
    db.close();
  });

  it("reports real change counts for bound tenant-filtered updates", async () => {
    const db = createSqliteD1!();
    db.exec("CREATE TABLE sessions (id TEXT, tenant_id TEXT, status TEXT)");
    db.exec("INSERT INTO sessions VALUES ('s1','tenant-a','active'), ('s1','tenant-b','active')");
    const result = await db.prepare("UPDATE sessions SET status = ? WHERE id = ? AND tenant_id = ?").bind("closed", "s1", "tenant-a").run();
    expect(result.meta.changes).toBe(1);
    const rows = await db.prepare("SELECT tenant_id, status FROM sessions ORDER BY tenant_id").all();
    expect(rows.results).toEqual([{ tenant_id: "tenant-a", status: "closed" }, { tenant_id: "tenant-b", status: "active" }]);
    db.close();
  });

  it("batch is atomic: a failing statement rolls back the earlier ones", async () => {
    const db = createSqliteD1!();
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY)");
    await expect(db.batch([
      db.prepare("INSERT INTO items VALUES (?)").bind("a"),
      db.prepare("INSERT INTO items VALUES (?)").bind("a"),
    ])).rejects.toThrow();
    const count = await db.prepare("SELECT COUNT(*) AS n FROM items").first<{ n: number }>();
    expect(count).toEqual({ n: 0 });
    db.close();
  });

  it("refuses to start when a migration fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "d1-bad-"));
    writeFileSync(join(dir, "0001_bad.sql"), "CREATE TABLE ok (id TEXT);\nNOT VALID SQL;");
    expect(() => createSqliteD1!({ migrationsDir: dir })).toThrow();
  });
});
