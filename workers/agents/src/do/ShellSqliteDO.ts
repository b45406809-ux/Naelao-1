import { DurableObject } from "cloudflare:workers";
import {
  SHELL_SQLITE_MODES, formatResultSet, parseDotCommand, splitScript, sqlLiteral, stripLeading, unescapeSeparator,
  type ScriptItem, type ShellSqliteExecInput, type ShellSqliteExecResult, type ShellSqliteMode,
} from "../script-engine/shell-extras/sqlite3.js";

export type { ShellSqliteExecInput, ShellSqliteExecResult, ShellSqliteMode };

/**
 * Per-database SQLite for the agent shell's `sqlite3` command, on Durable Object SQLite storage.
 * One instance per (project or space scope + database path): `idFromName(`${scope}:${normalizedDbPath}`)`.
 *
 * Transactions: DO SQLite rejects `BEGIN`/`COMMIT`/`SAVEPOINT`, so an explicit `BEGIN; ...; COMMIT;` run is
 * stripped of those statements and executed inside `ctx.storage.transactionSync`. `ROLLBACK`, a failing statement or
 * a missing `COMMIT` roll the whole block back. A script stops at its first error (like `sqlite3 -bail`).
 * Parameters (`input.params`) bind to the first data statement of the script.
 */
export const MAX_OUTPUT_BYTES = 1024 * 1024;
export const DEFAULT_MAX_ROWS = 10_000;
const SAFE_PRAGMAS = new Set(["table_info", "table_list", "index_list", "foreign_keys"]);
const READ_WORDS = new Set(["SELECT", "VALUES", "EXPLAIN", "PRAGMA", "WITH"]);
const INTERNAL = String.raw`name NOT LIKE 'sqlite\_%' ESCAPE '\' AND name NOT LIKE '\_cf\_%' ESCAPE '\'`;
const BOOL_ON = /^(on|1|yes|true)$/i;

/** Minimal storage surface used here (satisfied by `DurableObjectStorage`; fakeable in tests). */
export interface ShellSqliteStorage {
  sql: { exec(query: string, ...bindings: unknown[]): { columnNames: string[]; rowsWritten: number; raw(): IterableIterator<unknown[]> } };
  transactionSync<T>(closure: () => T): T;
  deleteAll(): Promise<void>;
}

class ShellSqlError extends Error {}
class Rollback extends Error {}

type TxnKind = "begin" | "commit" | "rollback" | "savepoint";
function txnKind(sql: string): TxnKind | undefined {
  const s = stripLeading(sql).replace(/\s+/g, " ").trim();
  if (/^begin( (deferred|immediate|exclusive))?( transaction)?$/i.test(s)) return "begin";
  if (/^(commit|end)( transaction)?$/i.test(s)) return "commit";
  if (/^rollback( transaction)?$/i.test(s)) return "rollback";
  if (/^(savepoint|release|rollback)\b/i.test(s)) return "savepoint";
  return undefined;
}

class Runner {
  mode: ShellSqliteMode;
  header: boolean;
  separator: string | undefined;
  nullValue: string;
  out = "";
  rows = 0;
  changes = 0;
  truncated = false;
  rowCapHit = false;
  quit = false;
  private params: unknown[] | undefined;
  private readonly maxRows: number;

  constructor(private readonly storage: ShellSqliteStorage, private readonly input: ShellSqliteExecInput) {
    this.mode = input.mode ?? "list";
    this.header = input.header ?? false;
    this.separator = input.separator;
    this.nullValue = input.nullValue ?? "";
    this.params = input.params;
    this.maxRows = Math.max(1, Math.floor(input.maxRows ?? DEFAULT_MAX_ROWS));
  }

  emit(text: string): void {
    if (this.truncated || !text) return;
    const room = MAX_OUTPUT_BYTES - this.out.length;
    if (text.length > room) { this.out += text.slice(0, room); this.truncated = true; } else this.out += text;
  }

  /** Internal metadata query (no guard); returns all rows. */
  private query(sql: string, ...bindings: unknown[]): unknown[][] {
    return Array.from(this.storage.sql.exec(sql, ...bindings).raw());
  }

  private guard(sql: string): void {
    if (/(?<![A-Za-z0-9_$])_cf_/i.test(sql)) throw new ShellSqlError("access to _cf_ tables is not allowed");
    const s = stripLeading(sql);
    const word = (/^[A-Za-z]+/.exec(s)?.[0] ?? "").toUpperCase();
    if (word === "ATTACH" || word === "DETACH") throw new ShellSqlError(`${word} is not allowed`);
    if (/\bload_extension\s*\(/i.test(sql)) throw new ShellSqlError("load_extension is not allowed");
    if (word === "PRAGMA") {
      const name = /^pragma\s+(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)/i.exec(s)?.[1]?.toLowerCase() ?? "";
      if (!SAFE_PRAGMAS.has(name)) throw new ShellSqlError(`PRAGMA ${name || "(unknown)"} is not allowed (allowed: ${[...SAFE_PRAGMAS].join(", ")})`);
      if (name !== "foreign_keys" && s.includes("=")) throw new ShellSqlError(`PRAGMA ${name} cannot be assigned`);
    }
    if (this.input.readonly) {
      const writes = word === "WITH" && /\b(insert|update|delete|replace|create|drop|alter)\b/i.test(s);
      if (!READ_WORDS.has(word) || writes || (word === "PRAGMA" && s.includes("="))) throw new ShellSqlError("attempt to write a readonly database");
    }
  }

  private statement(sql: string): void {
    this.guard(sql);
    const params = this.params ?? [];
    this.params = undefined;
    const cursor = this.storage.sql.exec(sql, ...params);
    const columns = [...cursor.columnNames];
    const rows: unknown[][] = [];
    for (const row of cursor.raw()) {
      if (!columns.length) continue;
      if (this.rows + rows.length >= this.maxRows) { this.rowCapHit = true; break; }
      rows.push(row);
    }
    this.changes += cursor.rowsWritten;
    this.rows += rows.length;
    this.emit(formatResultSet(columns, rows, { mode: this.mode, header: this.header, separator: this.separator, nullValue: this.nullValue }));
    if (this.rowCapHit) throw new ShellSqlError(`row limit of ${this.maxRows} reached; output truncated`);
  }

  private dumpTable(name: string, sql: string): void {
    this.emit(`${sql};\n`);
    const q = `"${name.replace(/"/g, '""')}"`;
    const cursor = this.storage.sql.exec(`SELECT * FROM ${q}`);
    for (const row of cursor.raw()) {
      if (this.truncated) break;
      this.emit(`INSERT INTO ${q} VALUES(${row.map(sqlLiteral).join(",")});\n`);
    }
  }

  private dot(line: string): void {
    const { name, args } = parseDotCommand(line);
    if (/(?<![A-Za-z0-9_$])_cf_/i.test(line)) throw new ShellSqlError("access to _cf_ tables is not allowed");
    const names = (rows: unknown[][]) => rows.map((r) => String(r[0]));
    switch (name) {
      case "tables": {
        const pattern = args[0];
        this.emit(names(this.query(`SELECT name FROM sqlite_master WHERE type IN ('table','view') AND ${INTERNAL}${pattern ? " AND name LIKE ?" : ""} ORDER BY 1`, ...(pattern ? [pattern] : []))).map((n) => `${n}\n`).join(""));
        return;
      }
      case "indexes":
      case "indices": {
        const table = args[0];
        this.emit(names(this.query(`SELECT name FROM sqlite_master WHERE type = 'index' AND ${INTERNAL}${table ? " AND tbl_name LIKE ?" : ""} ORDER BY 1`, ...(table ? [table] : []))).map((n) => `${n}\n`).join(""));
        return;
      }
      case "schema": {
        const table = args[0];
        const rows = this.query(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND ${INTERNAL}${table ? " AND tbl_name LIKE ?" : ""} ORDER BY tbl_name, type = 'table' DESC, name`, ...(table ? [table] : []));
        this.emit(rows.map((r) => `${String(r[0])};\n`).join(""));
        return;
      }
      case "dump": {
        const table = args[0];
        const tables = this.query(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL AND ${INTERNAL}${table ? " AND name LIKE ?" : ""} ORDER BY rowid`, ...(table ? [table] : []));
        this.emit("PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n");
        for (const [n, sql] of tables) this.dumpTable(String(n), String(sql));
        const rest = this.query(`SELECT sql FROM sqlite_master WHERE type IN ('index','trigger','view') AND sql IS NOT NULL AND ${INTERNAL}${table ? " AND tbl_name LIKE ?" : ""} ORDER BY rowid`, ...(table ? [table] : []));
        for (const [sql] of rest) this.emit(`${String(sql)};\n`);
        this.emit("COMMIT;\n");
        return;
      }
      case "headers":
      case "header": this.header = BOOL_ON.test(args[0] ?? ""); return;
      case "mode": {
        const mode = (args[0] ?? "").toLowerCase();
        if (!(SHELL_SQLITE_MODES as readonly string[]).includes(mode)) throw new ShellSqlError(`mode should be one of: ${SHELL_SQLITE_MODES.join(" ")}`);
        this.mode = mode as ShellSqliteMode;
        this.separator = undefined;
        return;
      }
      case "separator":
        if (args[0] === undefined) throw new ShellSqlError("usage: .separator COL ?ROW?");
        this.separator = unescapeSeparator(args[0]);
        return;
      case "nullvalue": this.nullValue = args[0] ?? ""; return;
      case "print": this.emit(`${args.join(" ")}\n`); return;
      case "bail": case "timer": case "echo": case "width": return;
      case "quit": case "exit": this.quit = true; return;
      case "import": case "read": throw new ShellSqlError(`.${name} is handled by the sqlite3 command, not the database`);
      default: throw new ShellSqlError(`unknown command or invalid arguments: "${name}". Enter ".help" for help`);
    }
  }

  run(items: ScriptItem[], inTxn: boolean): void {
    for (let i = 0; i < items.length && !this.quit; i++) {
      const item = items[i]!;
      if (item.kind === "dot") { this.dot(item.text); continue; }
      const kind = txnKind(item.text);
      if (kind === "savepoint") throw new ShellSqlError("SAVEPOINT is not supported; use BEGIN ... COMMIT");
      if (kind === "commit" || kind === "rollback") throw new ShellSqlError(`cannot ${kind} - no transaction is active`);
      if (kind !== "begin") { this.statement(item.text); continue; }
      if (inTxn) throw new ShellSqlError("cannot start a transaction within a transaction");
      let j = i + 1;
      while (j < items.length && !(items[j]!.kind === "sql" && ["commit", "rollback"].includes(txnKind((items[j] as { text: string }).text) ?? ""))) j++;
      const end = j < items.length ? txnKind((items[j] as { text: string }).text) : undefined;
      const saved = { changes: this.changes, rows: this.rows };
      try {
        this.storage.transactionSync(() => {
          this.run(items.slice(i + 1, j), true);
          if (end !== "commit") throw new Rollback();
        });
      } catch (error) {
        if (!(error instanceof Rollback)) throw error;
        this.changes = saved.changes;
        if (end === undefined) throw new ShellSqlError("transaction not committed (no COMMIT before end of input); rolled back");
      }
      i = j;
    }
  }
}

/** Runs a sqlite3 script against `storage`. Exported for tests; the DO method is a thin wrapper. */
export function runShellSqlite(storage: ShellSqliteStorage, input: ShellSqliteExecInput): ShellSqliteExecResult {
  const runner = new Runner(storage, input);
  let error: string | undefined;
  try {
    runner.run(splitScript(input.sql), false);
  } catch (e) {
    error = `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (!error && runner.truncated) error = `Error: output truncated at ${MAX_OUTPUT_BYTES} bytes`;
  return { ok: !error, output: runner.out, ...(error ? { error } : {}), changes: runner.changes, rows: runner.rows };
}

export class ShellSqliteDO extends DurableObject<Record<string, unknown>> {
  async exec(input: ShellSqliteExecInput): Promise<ShellSqliteExecResult> {
    return runShellSqlite(this.ctx.storage as unknown as ShellSqliteStorage, input);
  }

  size(): number {
    return this.ctx.storage.sql.databaseSize;
  }

  async drop(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
