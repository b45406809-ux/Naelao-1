/**
 * A real in-memory SQLite engine (Node's built-in `node:sqlite`, Node 22+) wrapped to look
 * like a Durable Object's `ctx.storage.sql` (the `SqlStorage` interface from @naelao/db /
 * @cloudflare/workers-types: `.exec(query, ...params)` returning `{ toArray() }`).
 *
 * This lets DO classes (SpaceDO, NaelaoAgentDO, ...) be unit-tested by running their REAL
 * `applyMigrations`/SQL against a real engine, instead of hand-rolling a regex-matching fake
 * per test file (fragile — see memory-os.test.ts's fakeSql, kept as-is since it predates this
 * helper, but new DO tests should prefer this).
 */
import { createRequire } from "node:module";

// Vite's builtin-module allowlist predates node:sqlite (still experimental as of Node 22),
// so a static `import ... from "node:sqlite"` gets mis-resolved as a bare package by Vite's
// dev-transform pipeline. Routing through Node's own `require` sidesteps Vite entirely.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface DOSqlStorage {
  /** `changes` (writes only) is what D1 reports as meta.changes, for tests that stand a D1 on this double. */
  exec<T = unknown>(query: string, ...params: unknown[]): { toArray(): T[]; rowsWritten: number; changes?: number };
  /** Allocated bytes, as Cloudflare reports it; the page pragmas are refused there. */
  readonly databaseSize: number;
}

/** ctx.storage's JS transaction API — real Cloudflare DO SQLite storage requires
 *  transactionSync()/transaction() instead of raw SQL BEGIN/COMMIT (see @naelao/db's
 *  applyMigrations). node:sqlite has no such restriction, so this wraps the closure in a
 *  real transaction against the same in-memory engine, which is a true test double —
 *  a thrown exception rolls back exactly like the real API's own guarantee. */
export interface DOStorage {
  sql: DOSqlStorage;
  transactionSync<T>(closure: () => T): T;
  deleteAll(): Promise<void>;
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

function buildStorage(db: InstanceType<typeof DatabaseSync>): DOStorage {
  let alarm: number | null = null;
  // Real DO SQLite keeps compiled statements between calls; so does this double, for load tests to mean anything.
  const statements = new Map<string, ReturnType<InstanceType<typeof DatabaseSync>["prepare"]>>();
  const prepared = (query: string) => {
    let statement = statements.get(query);
    if (!statement) statements.set(query, statement = db.prepare(query));
    return statement;
  };
  // Real DO SQLite's rowsWritten counts index writes too (measured on workerd: a row inserted under a TEXT
  // primary key writes 2, each further index 1 more; an update adds 1 per index it changes; a delete writes 1).
  // Reporting changed rows instead hid `rowsWritten !== 1` checks that failed every successful write.
  const indexWrites = (query: string) => {
    const write = /^(?:(insert|replace)(?:\s+or\s+\w+)?\s+into|(update)(?:\s+or\s+\w+)?)\s+["`]?(\w+)["`]?([\s\S]*)/i.exec(query);
    if (!write) return 0;
    const [, , update, table, rest] = write;
    const set = update ? /\bset\b([\s\S]*?)(?:\bwhere\b|\breturning\b|$)/i.exec(rest!)?.[1] ?? "" : "";
    return (db.prepare(`PRAGMA index_list("${table}")`).all() as Array<{ name: string }>).filter(index =>
      !update || (db.prepare(`PRAGMA index_info("${index.name}")`).all() as Array<{ name: string }>)
        .some(column => new RegExp(`(?:^|,)\\s*["\`]?${column.name}["\`]?\\s*=`, "i").test(set))).length;
  };
  const pragma = (name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[0] ?? 0);
  const sql: DOSqlStorage = {
    get databaseSize() { return pragma("page_count") * pragma("page_size"); },
    exec(query: string, ...params: unknown[]) {
      const trimmed = query.trim();
      // A SELECT always goes through a prepared statement, REGARDLESS of param count — a
      // param-less "SELECT * FROM t" (no WHERE-clause placeholders) is a legitimate query real
      // DO SqlStorage.exec() returns rows for (see SpaceTypeRegistryDO's `GET /types`, which
      // does exactly this). The old `params.length === 0` branch below used to swallow this
      // case into the DDL path (db.exec() executes but discards results), silently returning
      // empty rows for any param-less SELECT.
      // PRAGMA table_info is a read operation too. node:sqlite's db.exec() executes it but
      // discards the rows, which made TaskDO's additive project_id migration think the column
      // was missing and try to add a column already present in its CREATE TABLE statement.
      // "WITH ... SELECT" is a read as well; a WITH that writes keeps the path below.
      if (/^(?:select|with\b(?![\s\S]*\b(?:insert|update|delete|replace)\s)|pragma\s+table_info\b|explain\s+query\s+plan\b)/i.test(trimmed)) {
        return { toArray: () => prepared(trimmed).all(...(params as never[])) as never[], rowsWritten: 0 };
      }
      // INSERT/UPDATE/DELETE ... RETURNING yields rows on real DO SQLite (production uses it to claim rows,
      // because DO rowsWritten also counts index writes and cannot mean "rows changed").
      if (/\breturning\b/i.test(trimmed) && /^(?:insert|update|delete|replace)\b/i.test(trimmed)) {
        const rows = prepared(trimmed).all(...(params as never[])) as never[];
        return { toArray: () => rows, rowsWritten: rows.length };
      }
      if (params.length === 0) {
        // Multi-statement DDL (CREATE TABLE; ...; ALTER ...), or a single non-SELECT statement
        // with no placeholders (e.g. "DELETE FROM buckets"). Real CF DO SQLite storage rejects
        // PRAGMA journal_mode/synchronous changes and raw BEGIN/SAVEPOINT/COMMIT transaction
        // control outright — production code must never send these (see CLAUDE.md's "DO SQLite
        // Pattern" and @naelao/db's applyMigrations, which now uses transactionSync() below
        // instead of raw SQL). Stripped here defensively in case a stray one shows up anyway.
        const stripped = trimmed.replace(/PRAGMA\s+(journal_mode|synchronous)\s*=\s*\w+\s*;?/gi, "");
        db.exec(stripped);
        return { toArray: () => [], rowsWritten: 0 };
      }
      const stmt = prepared(trimmed);
      const result = stmt.run(...(params as never[]));
      const changed = Number(result.changes ?? 0);
      return { toArray: () => [], changes: changed, rowsWritten: changed && changed * (1 + indexWrites(trimmed)) };
    },
  };
  return {
    sql,
    transactionSync<T>(closure: () => T): T {
      db.exec("BEGIN");
      try {
        const result = closure();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async deleteAll() {
      db.exec("PRAGMA foreign_keys=OFF");
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
      for (const { name } of tables) db.exec(`DROP TABLE IF EXISTS "${name.replaceAll('"', '""')}"`);
      const views = db.prepare("SELECT name FROM sqlite_master WHERE type='view'").all() as Array<{ name: string }>;
      for (const { name } of views) db.exec(`DROP VIEW IF EXISTS "${name.replaceAll('"', '""')}"`);
      db.exec("PRAGMA foreign_keys=ON");
      alarm = null;
    },
    async getAlarm() { return alarm; },
    async setAlarm(scheduledTime: number | Date) { alarm = scheduledTime instanceof Date ? scheduledTime.getTime() : scheduledTime; },
    async deleteAlarm() { alarm = null; },
  };
}

/** Back-compat: most call sites only ever needed `.sql` (ctx.storage.sql). Prefer
 *  createDOStorage() for any DO whose ensureInit() calls applyMigrations (SpaceDO,
 *  ProductUserDO) — it needs ctx.storage.transactionSync, not just ctx.storage.sql. */
export function createDOSqlStorage(): DOSqlStorage {
  return buildStorage(new DatabaseSync(":memory:")).sql;
}

/** Full ctx.storage double: { sql, transactionSync }, backed by one shared in-memory engine. */
export function createDOStorage(): DOStorage {
  return buildStorage(new DatabaseSync(":memory:"));
}
