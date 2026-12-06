// Test-only: a node:sqlite-backed stand-in for the subset of D1 the Spaces routes use
// (prepare/bind/first/all/run and transactional batch).
import { createRequire } from "node:module";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export function sqliteD1(schema: string) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const platform = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...bound: unknown[]) { values = bound; return statement; },
        async first<T>() { return (db.prepare(sql).get(...values as never[]) ?? null) as T | null; },
        async all<T>() { return { results: db.prepare(sql).all(...values as never[]) as T[] }; },
        async run() {
          const result = db.prepare(sql).run(...values as never[]);
          return { meta: { changes: Number(result.changes ?? 0) } };
        },
      };
      return statement;
    },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { db, platform };
}

export const PLATFORM_SCHEMA = `
  CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', product_id TEXT);
  CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT);
  CREATE TABLE space_members (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, end_user_id TEXT NOT NULL,
    email TEXT, display_name TEXT, role TEXT NOT NULL DEFAULT 'member', created_at TEXT NOT NULL DEFAULT (datetime('now')), suspended_at TEXT);
  CREATE UNIQUE INDEX idx_sm_unique ON space_members (space_id, end_user_id);
  CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, actor_id TEXT, actor_type TEXT NOT NULL DEFAULT 'user',
    event_type TEXT NOT NULL, resource_type TEXT, resource_id TEXT, event_data TEXT NOT NULL DEFAULT '{}', ip_address TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
`;
