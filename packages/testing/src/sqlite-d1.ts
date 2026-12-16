// Real-SQL D1 test double. Runs every statement in SQLite (node:sqlite, built in since Node 22.5)
// and applies infra/migrations in filename order. Errors surface as rejections, never as zero changes.

import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../../infra/migrations/", import.meta.url));

export interface SqliteD1Options {
  /** Directory of `.sql` migrations applied in filename order. Defaults to the repository's infra/migrations. */
  migrationsDir?: string;
}

export interface SqliteD1Meta {
  changes: number;
  last_row_id: number;
  duration: number;
}

type Param = string | number | bigint | Uint8Array | null;

function toParam(value: unknown): Param {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  throw new TypeError(`unsupported_d1_bind_type:${typeof value}`);
}

const RETURNS_ROWS = /^\s*(select|with|pragma|explain|values)\b|\breturning\b/i;

export class SqliteD1Statement {
  private params: Param[] = [];

  constructor(
    private readonly db: SqliteD1Database,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): this {
    this.params = values.map(toParam);
    return this;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: SqliteD1Meta }> {
    const started = performance.now();
    const results = this.db.raw(this.sql).all(...this.params) as T[];
    return { results, success: true, meta: { changes: 0, last_row_id: 0, duration: performance.now() - started } };
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.db.raw(this.sql).all(...this.params)[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    if (column !== undefined) return (row[column] ?? null) as T;
    return row as T;
  }

  async run(): Promise<{ success: true; results: never[]; meta: SqliteD1Meta }> {
    const started = performance.now();
    if (RETURNS_ROWS.test(this.sql)) {
      const results = this.db.raw(this.sql).all(...this.params) as never[];
      return { success: true, results, meta: { changes: 0, last_row_id: 0, duration: performance.now() - started } };
    }
    const info = this.db.raw(this.sql).run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid), duration: performance.now() - started },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    return this.db.raw(this.sql).all(...this.params).map((row) => Object.values(row as Record<string, unknown>)) as T[];
  }
}

export class SqliteD1Database {
  private readonly database: DatabaseSync;

  /** Opens an in-memory database and applies every migration. Throws if any migration fails. */
  constructor(options: SqliteD1Options = {}) {
    this.database = new DatabaseSync(":memory:");
    const dir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
    const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
    for (const file of files) {
      try {
        this.database.exec(readFileSync(`${dir}/${file}`, "utf8"));
      } catch (error) {
        this.database.close();
        throw new Error(`migration_failed:${file}:${(error as Error).message}`);
      }
    }
  }

  /** Lazy by design: like D1, a bad statement fails when it is run, not when it is prepared. */
  prepare(sql: string): SqliteD1Statement {
    return new SqliteD1Statement(this, sql);
  }

  /** Runs several statements in one call. Returns the number of statements and the elapsed time. */
  exec(sql: string): { count: number; duration: number } {
    const started = performance.now();
    this.database.exec(sql);
    return { count: sql.split(";").filter((part) => part.trim().length > 0).length, duration: performance.now() - started };
  }

  /** Runs statements in one transaction, as D1 batch does. Any failure rolls every statement back. */
  async batch(statements: SqliteD1Statement[]): Promise<Array<Awaited<ReturnType<SqliteD1Statement["run"]>>>> {
    this.database.exec("BEGIN");
    try {
      const results: Array<Awaited<ReturnType<SqliteD1Statement["run"]>>> = [];
      for (const statement of statements) results.push(await statement.run());
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  /** @internal used by statements; exposes the synchronous SQLite handle. */
  raw(sql: string): { all(...params: Param[]): Record<string, unknown>[]; run(...params: Param[]): { changes: number | bigint; lastInsertRowid: number | bigint } } {
    const statement = this.database.prepare(sql);
    return {
      all: (...params: Param[]) => statement.all(...params) as Record<string, unknown>[],
      run: (...params: Param[]) => statement.run(...params),
    };
  }

  close(): void {
    this.database.close();
  }
}

export function createSqliteD1(options: SqliteD1Options = {}): SqliteD1Database {
  return new SqliteD1Database(options);
}
