/**
 * `sqlite3` for the just-bash shell, backed by Durable Object SQLite (see `do/ShellSqliteDO.ts`).
 *
 * just-bash's own sqlite3 (sql.js) needs worker threads and is not available in the browser entry, so this
 * command is a thin CLI client: it parses the sqlite3 command line, splits the script, handles the dot-commands
 * that need the shell filesystem (`.import`, `.read`) and sends everything else to the per-database DO.
 * This file also holds the pure script splitter and result formatters shared with the DO.
 */
import type * as JustBash from "just-bash/browser";

export type ShellSqliteMode = "list" | "csv" | "json" | "line" | "column" | "table" | "markdown" | "tabs";
export const SHELL_SQLITE_MODES: readonly ShellSqliteMode[] = ["list", "csv", "json", "line", "column", "table", "markdown", "tabs"];

export interface ShellSqliteExecInput {
  sql: string;
  params?: unknown[];
  mode?: ShellSqliteMode;
  header?: boolean;
  separator?: string | undefined;
  nullValue?: string;
  maxRows?: number;
  /** Reject anything that is not a read (used by `sqlite3 -readonly`). */
  readonly?: boolean;
}
export interface ShellSqliteExecResult { ok: boolean; output: string; error?: string; changes?: number; rows?: number }
export interface Sqlite3Backend {
  exec(input: ShellSqliteExecInput): Promise<ShellSqliteExecResult>;
  /** Present on real backends: drops the whole database (used for `:memory:` scopes). */
  drop?(): Promise<void>;
}
type DefineCommand = typeof JustBash.defineCommand;

// ---------------------------------------------------------------- script splitting

export type ScriptItem = { kind: "sql"; text: string } | { kind: "dot"; text: string };

/** Text of a statement without leading whitespace and comments. */
export function stripLeading(sql: string): string {
  let s = sql;
  for (;;) {
    const next = s.replace(/^\s+/, "").replace(/^--[^\n]*(\n|$)/, "").replace(/^\/\*[\s\S]*?(\*\/|$)/, "");
    if (next === s) return s;
    s = next;
  }
}

/**
 * Splits a sqlite3 script into SQL statements (without the final `;`) and dot-command lines. Respects quoted
 * strings/identifiers, `--` and block comments, and `CREATE TRIGGER ... BEGIN ... END;` bodies (including CASE..END).
 */
export function splitScript(input: string): ScriptItem[] {
  const items: ScriptItem[] = [];
  let cur = "";
  let meaningful = false;
  let words: string[] = [];
  let begun = false;
  let caseDepth = 0;
  let lastWord = "";
  const reset = () => { cur = ""; meaningful = false; words = []; begun = false; caseDepth = 0; lastWord = ""; };
  const flush = () => {
    if (meaningful) items.push({ kind: "sql", text: cur.trim() });
    reset();
  };
  const isTrigger = () => words[0] === "CREATE" && (words[1] === "TRIGGER" || ((words[1] === "TEMP" || words[1] === "TEMPORARY") && words[2] === "TRIGGER"));
  const n = input.length;
  let i = 0;
  while (i < n) {
    const ch = input[i]!;
    if (!meaningful && ch === ".") {
      let end = input.indexOf("\n", i);
      if (end < 0) end = n;
      const line = input.slice(i, end).trim().replace(/;$/, "");
      items.push({ kind: "dot", text: line });
      reset();
      i = end + 1;
      continue;
    }
    if (ch === "-" && input[i + 1] === "-") {
      let end = input.indexOf("\n", i);
      if (end < 0) end = n;
      cur += input.slice(i, end);
      i = end;
    } else if (ch === "/" && input[i + 1] === "*") {
      let end = input.indexOf("*/", i + 2);
      end = end < 0 ? n : end + 2;
      cur += input.slice(i, end);
      i = end;
    } else if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const close = ch === "[" ? "]" : ch;
      let j = i + 1;
      while (j < n) {
        if (input[j] === close) {
          if (close !== "]" && input[j + 1] === close) { j += 2; continue; }
          break;
        }
        j++;
      }
      cur += input.slice(i, j + 1);
      meaningful = true;
      i = j + 1;
    } else if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(input[j]!)) j++;
      const word = input.slice(i, j);
      const up = word.toUpperCase();
      if (words.length < 4) words.push(up);
      if (isTrigger()) {
        if (up === "BEGIN" && !begun) begun = true;
        else if (begun && up === "CASE") caseDepth++;
        else if (begun && up === "END") {
          if (caseDepth > 0) { caseDepth--; lastWord = "CASE_END"; }
          else lastWord = "END";
        }
      }
      if (up !== "END") lastWord = up;
      cur += word;
      meaningful = true;
      i = j;
    } else if (ch === ";") {
      if (isTrigger() && (!begun || lastWord !== "END")) { cur += ch; i++; continue; }
      flush();
      i++;
    } else {
      cur += ch;
      if (!/\s/.test(ch)) meaningful = true;
      i++;
    }
  }
  flush();
  return items;
}

/** Splits a dot-command line into its lower-case name and arguments (single/double quotes group words). */
export function parseDotCommand(line: string): { name: string; args: string[] } {
  const args: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  const body = line.trim().replace(/^\./, "");
  for (const m of body.matchAll(re)) args.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3] ?? ""));
  const name = (args.shift() ?? "").toLowerCase();
  return { name, args };
}

/** Escape sequences accepted by `.separator` / `-separator` (`\t`, `\n`, `\r`, `\\`). */
export const unescapeSeparator = (s: string): string => s.replace(/\\([tnr\\])/g, (_, c: string) => (c === "t" ? "\t" : c === "n" ? "\n" : c === "r" ? "\r" : "\\"));

// ---------------------------------------------------------------- formatting

const hex = (b: ArrayBuffer | Uint8Array): string => Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const asBytes = (v: unknown): v is ArrayBuffer | Uint8Array => v instanceof ArrayBuffer || v instanceof Uint8Array;

/** Text of one cell as the sqlite3 CLI prints it in text modes. */
export function cellText(v: unknown, nullValue: string): string {
  if (v === null || v === undefined) return nullValue;
  if (asBytes(v)) return new TextDecoder().decode(v);
  return String(v);
}
const jsonValue = (v: unknown): string => (v === null || v === undefined ? "null" : asBytes(v) ? JSON.stringify(hex(v)) : JSON.stringify(v));

/** SQL literal for `.dump`. */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (asBytes(v)) return `X'${hex(v)}'`;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : v > 0 ? "9.0e+999" : v < 0 ? "-9.0e+999" : "NULL";
  if (typeof v === "bigint") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

export const DEFAULT_SEPARATORS: Record<ShellSqliteMode, string> = { list: "|", csv: ",", json: "", line: "", column: "", table: "", markdown: "", tabs: "\t" };
export interface FormatOptions { mode: ShellSqliteMode; header: boolean; separator?: string | undefined; nullValue: string }

const csvField = (s: string, sep: string): string => (s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Renders one result set like the sqlite3 CLI. Returns "" when there are no rows. */
export function formatResultSet(columns: string[], rows: unknown[][], o: FormatOptions): string {
  if (!rows.length) return "";
  const text = rows.map((r) => r.map((v) => cellText(v, o.nullValue)));
  const sep = o.separator ?? DEFAULT_SEPARATORS[o.mode];
  const lines: string[] = [];
  switch (o.mode) {
    case "json":
      return `[${rows.map((r) => `{${columns.map((c, i) => `${JSON.stringify(c)}:${jsonValue(r[i])}`).join(",")}}`).join(",\n")}]\n`;
    case "csv":
      if (o.header) lines.push(columns.map((c) => csvField(c, sep)).join(sep));
      for (const r of text) lines.push(r.map((c) => csvField(c, sep)).join(sep));
      break;
    case "list":
    case "tabs":
      if (o.header) lines.push(columns.join(sep));
      for (const r of text) lines.push(r.join(sep));
      break;
    case "line": {
      const w = Math.max(...columns.map((c) => c.length));
      text.forEach((r, ri) => {
        if (ri) lines.push("");
        r.forEach((c, i) => lines.push(`${columns[i]!.padStart(w)} = ${c}`));
      });
      break;
    }
    case "column":
    case "table": {
      const showHeader = o.mode === "table" || o.header;
      const widths = columns.map((c, i) => Math.max(showHeader ? c.length : 0, ...text.map((r) => Math.max(...r[i]!.split("\n").map((l) => l.length)))));
      if (o.mode === "column") {
        const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd();
        if (showHeader) lines.push(fmt(columns), widths.map((x) => "-".repeat(x)).join("  "));
        for (const r of text) lines.push(fmt(r));
      } else {
        const bar = `+${widths.map((x) => "-".repeat(x + 2)).join("+")}+`;
        const fmt = (r: string[]) => `| ${r.map((c, i) => c.padEnd(widths[i]!)).join(" | ")} |`;
        lines.push(bar, fmt(columns), bar);
        for (const r of text) lines.push(fmt(r));
        lines.push(bar);
      }
      break;
    }
    case "markdown": {
      const esc = (c: string) => c.replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${columns.map(esc).join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`);
      for (const r of text) lines.push(`| ${r.map(esc).join(" | ")} |`);
      break;
    }
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------- CSV

/** RFC 4180 parser (quoted fields, doubled quotes, embedded newlines, CRLF). */
export function parseCsv(text: string, sep = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let any = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") { quoted = true; any = true; }
    else if (text.startsWith(sep, i)) { row.push(field); field = ""; any = true; i += sep.length - 1; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (any || field !== "" || row.length) { row.push(field); rows.push(row); }
      row = []; field = ""; any = false;
    } else { field += ch; any = true; }
  }
  if (any || field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------- command

const ok = (stdout = "") => ({ stdout, stderr: "", exitCode: 0 });
const fail = (stderr: string, stdout = "") => ({ stdout, stderr: stderr.endsWith("\n") ? stderr : `${stderr}\n`, exitCode: 1 });
const quoteIdent = (n: string): string => `"${n.replace(/"/g, '""')}"`;
const MARKER = "SQLite format 3\u0000\n# Naelao marker file: this database lives in Durable Object SQLite storage, not in this file. Use the sqlite3 command to read or change it.\n";
const MAX_READ_DEPTH = 5;
const MAX_BIND_PARAMS = 100; // Durable Object SQLite limit per statement
const VERSION = "Durable Object SQLite (sqlite3-compatible; see `sqlite3 db .help`)";
const MODE_FLAGS: Record<string, ShellSqliteMode> = { json: "json", csv: "csv", line: "line", column: "column", table: "table", box: "table", markdown: "markdown", tabs: "tabs", list: "list" };

const decodeStdin = (s: string): string => {
  try { return new TextDecoder("utf-8", { fatal: true } as never).decode(Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)); } catch { return s; }
};
/** Re-renders items as script text: SQL gets an explicit `;` on its own line so trailing comments cannot swallow it. */
const render = (items: ScriptItem[]): string => items.map((it) => (it.kind === "dot" ? it.text : `${it.text}\n;`)).join("\n");
const asScript = (chunk: string): string => render(splitScript(chunk));

export function createSqlite3Command(defineCommand: DefineCommand, open: (dbPath: string) => Sqlite3Backend | null) {
  return defineCommand("sqlite3", async (args, ctx) => {
    let mode: ShellSqliteMode = "list";
    let header = false;
    let separator: string | undefined;
    let nullValue = "";
    let readonly = false;
    const cmds: string[] = [];
    const positional: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (positional.length || !a.startsWith("-") || a === "-") { positional.push(a); continue; }
      const flag = a.replace(/^--?/, "");
      const value = (): string | undefined => args[++i];
      if (flag in MODE_FLAGS) mode = MODE_FLAGS[flag]!;
      else if (flag === "header" || flag === "headers") header = true;
      else if (flag === "noheader") header = false;
      else if (flag === "readonly") readonly = true;
      else if (flag === "version") return ok(`${VERSION}\n`);
      else if (flag === "bail" || flag === "batch" || flag === "echo" || flag === "safe" || flag === "nofollow") continue;
      else if (flag === "separator" || flag === "nullvalue" || flag === "cmd") {
        const v = value();
        if (v === undefined) return fail(`sqlite3: Error: missing argument to ${a}`);
        if (flag === "separator") separator = unescapeSeparator(v);
        else if (flag === "nullvalue") nullValue = v;
        else cmds.push(v);
      } else return fail(`sqlite3: Error: unknown option: ${a}\nUse -help for a list of options.`);
    }
    const [dbArg, ...sqlArgs] = positional;
    const ephemeral = dbArg === undefined || dbArg === "" || dbArg === ":memory:";
    const dbPath = ephemeral ? `/:memory:/${crypto.randomUUID()}` : ctx.fs.resolvePath(ctx.cwd, dbArg);
    const script = [...cmds, ...(sqlArgs.length ? sqlArgs : [decodeStdin(ctx.stdin as unknown as string)])].map(asScript).join("\n");

    const parent = dbPath.replace(/\/[^/]*$/, "") || "/";
    if (!ephemeral) {
      try {
        if (!(await ctx.fs.exists(dbPath))) {
          if (readonly || !(await ctx.fs.exists(parent))) return fail(`Error: unable to open database "${dbArg}": unable to open database file`);
          await ctx.fs.writeFile(dbPath, MARKER);
        }
      } catch {
        return fail(`Error: unable to open database "${dbArg}": unable to open database file`);
      }
    }
    const backend = open(dbPath);
    if (!backend) return fail("sqlite3: database storage is not available in this shell");

    let stdout = "";
    let stderr = "";
    const state = { mode, header, separator, nullValue };
    let pending: ScriptItem[] = [];
    const flush = async (): Promise<boolean> => {
      if (!pending.length) return true;
      const sql = render(pending);
      pending = [];
      const r = await backend.exec({ sql, ...state, readonly });
      stdout += r.output;
      if (r.ok) return true;
      stderr += `${r.error ?? "Error: failed"}\n`;
      return false;
    };
    const execParams = async (sql: string, params: unknown[]): Promise<ShellSqliteExecResult> => backend.exec({ sql, params, mode: "json", readonly });

    const importFile = async (importArgs: string[]): Promise<string | undefined> => {
      let csv = state.mode === "csv";
      let skip = 0;
      const files: string[] = [];
      for (let i = 0; i < importArgs.length; i++) {
        const a = importArgs[i]!;
        if (a === "--csv") csv = true;
        else if (a === "--skip") skip = Number.parseInt(importArgs[++i] ?? "0", 10) || 0;
        else if (a === "-v" || a === "--ascii") continue;
        else files.push(a);
      }
      if (files.length !== 2) return "Error: .import requires FILE and TABLE: .import [--csv] [--skip N] FILE TABLE";
      const [file, table] = files as [string, string];
      let text: string;
      try { text = await ctx.fs.readFile(ctx.fs.resolvePath(ctx.cwd, file)); } catch { return `Error: cannot open "${file}"`; }
      const sep = state.separator ?? (state.mode === "tabs" ? "\t" : csv ? "," : "|");
      let rows = csv ? parseCsv(text, sep) : text.split(/\r?\n/).filter((l, i, all) => l !== "" || i < all.length - 1).map((l) => l.split(sep));
      rows = rows.slice(skip);
      const exists = await execParams("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [table]);
      if (!exists.ok) return exists.error ?? "Error: import failed";
      let columns: number;
      if (exists.output.trim()) {
        const info = await execParams(`PRAGMA table_info(${quoteIdent(table)})`, []);
        if (!info.ok) return info.error ?? "Error: import failed";
        columns = (JSON.parse(info.output || "[]") as unknown[]).length;
      } else {
        const names = rows.shift();
        if (!names) return undefined;
        columns = names.length;
        const created = await execParams(`CREATE TABLE ${quoteIdent(table)}(${names.map((n, i) => `${quoteIdent(n || `column${i + 1}`)} TEXT`).join(", ")})`, []);
        if (!created.ok) return created.error ?? "Error: import failed";
      }
      if (!columns || !rows.length) return undefined;
      const perStatement = Math.max(1, Math.floor(MAX_BIND_PARAMS / columns));
      const tuple = `(${Array(columns).fill("?").join(",")})`;
      for (let at = 0; at < rows.length; at += perStatement) {
        const chunk = rows.slice(at, at + perStatement);
        const params = chunk.flatMap((r) => Array.from({ length: columns }, (_, i) => r[i] ?? null));
        const r = await execParams(`INSERT INTO ${quoteIdent(table)} VALUES ${chunk.map(() => tuple).join(",")}`, params);
        if (!r.ok) return r.error ?? "Error: import failed";
      }
      return undefined;
    };

    /** Inlines `.read FILE` (recursively, depth-limited) so the result is one flat item list. */
    const expand = async (items: ScriptItem[], depth: number): Promise<ScriptItem[] | string> => {
      const out: ScriptItem[] = [];
      for (const it of items) {
        const cmd = it.kind === "dot" ? parseDotCommand(it.text) : undefined;
        if (cmd?.name !== "read") { out.push(it); continue; }
        if (depth >= MAX_READ_DEPTH) return "Error: .read nesting too deep";
        if (!cmd.args[0]) return "Error: .read requires FILE";
        let body: string;
        try { body = await ctx.fs.readFile(ctx.fs.resolvePath(ctx.cwd, cmd.args[0])); } catch { return `Error: cannot open "${cmd.args[0]}"`; }
        const inner = await expand(splitScript(body), depth + 1);
        if (typeof inner === "string") return inner;
        out.push(...inner);
      }
      return out;
    };

    try {
      const items = await expand(splitScript(script), 0);
      if (typeof items === "string") return fail(items);
      for (const it of items) {
        const cmd = it.kind === "dot" ? parseDotCommand(it.text) : undefined;
        if (cmd?.name === "quit" || cmd?.name === "exit") break;
        if (cmd?.name === "import") {
          if (!(await flush())) return fail(stderr, stdout);
          const err = await importFile(cmd.args);
          if (err) return fail(err, stdout);
          continue;
        }
        if (cmd?.name === "mode" && cmd.args[0] && (SHELL_SQLITE_MODES as readonly string[]).includes(cmd.args[0].toLowerCase())) {
          state.mode = cmd.args[0].toLowerCase() as ShellSqliteMode;
          state.separator = undefined;
        } else if (cmd && (cmd.name === "headers" || cmd.name === "header")) state.header = /^(on|1|yes|true)$/i.test(cmd.args[0] ?? "");
        else if (cmd?.name === "separator" && cmd.args[0] !== undefined) state.separator = unescapeSeparator(cmd.args[0]);
        else if (cmd?.name === "nullvalue") state.nullValue = cmd.args[0] ?? "";
        pending.push(it);
      }
      if (!(await flush())) return fail(stderr, stdout);
      return ok(stdout);
    } catch (error) {
      return fail(`Error: ${error instanceof Error ? error.message : String(error)}`, stdout);
    } finally {
      if (ephemeral) await backend.drop?.().catch(() => undefined);
    }
  });
}
