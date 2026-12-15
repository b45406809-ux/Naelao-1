import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ShellSqliteDO, runShellSqlite, type ShellSqliteStorage } from "./ShellSqliteDO.js";
import { formatResultSet, parseCsv, parseDotCommand, splitScript } from "../script-engine/shell-extras/sqlite3.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** Real in-memory SQLite shaped like DO storage; `_cf_KV` mimics the DO internal table. */
function fakeStorage(): ShellSqliteStorage & { log: string[]; sql: { databaseSize: number } } {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE _cf_KV(key TEXT PRIMARY KEY, value BLOB)");
  const log: string[] = [];
  return {
    log,
    sql: {
      databaseSize: 4096,
      exec(query: string, ...bindings: unknown[]) {
        log.push(query);
        if (/^\s*(begin|commit|savepoint)\b/i.test(query)) throw new Error("transaction control is not allowed in DO SQLite");
        const stmt = db.prepare(query);
        const columnNames = stmt.columns().map((c) => c.name);
        let rows: unknown[][] = [];
        let rowsWritten = 0;
        if (columnNames.length) {
          stmt.setReturnArrays(true);
          rows = stmt.all(...(bindings as never[])) as unknown[][];
        } else rowsWritten = Number(stmt.run(...(bindings as never[])).changes);
        return { columnNames, rowsWritten, raw: () => rows[Symbol.iterator]() as IterableIterator<unknown[]> };
      },
    },
    transactionSync<T>(fn: () => T): T {
      db.exec("BEGIN");
      try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    async deleteAll() { /* covered by the DO wrapper test */ },
  };
}

describe("splitScript", () => {
  it("splits statements, honouring quotes and comments", () => {
    expect(splitScript("select 'a;b'; -- x; y\nselect \"c;\" /* ; */ ; select 3")).toEqual([
      { kind: "sql", text: "select 'a;b'" },
      { kind: "sql", text: "-- x; y\nselect \"c;\" /* ; */" },
      { kind: "sql", text: "select 3" },
    ]);
  });
  it("keeps trigger bodies (BEGIN..END with CASE) in one statement", () => {
    const trig = "CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET b = CASE WHEN new.a > 1 THEN 'x' ELSE 'y' END; DELETE FROM u; END";
    expect(splitScript(`${trig}; select 1;`)).toEqual([{ kind: "sql", text: trig }, { kind: "sql", text: "select 1" }]);
  });
  it("recognises dot-commands only at statement start and drops comment-only input", () => {
    expect(splitScript(".headers on\n.mode csv\nselect 1.5;\n-- done")).toEqual([
      { kind: "dot", text: ".headers on" }, { kind: "dot", text: ".mode csv" }, { kind: "sql", text: "select 1.5" },
    ]);
  });
  it("parses dot-command arguments with quotes", () => {
    expect(parseDotCommand(`.import --csv "my file.csv" t`)).toEqual({ name: "import", args: ["--csv", "my file.csv", "t"] });
  });
});

describe("formatResultSet", () => {
  const cols = ["a", "b"];
  const rows: unknown[][] = [[1, "x,y"], [null, 'q"z']];
  const base = { header: false, nullValue: "" };
  it("list / tabs / csv", () => {
    expect(formatResultSet(cols, rows, { ...base, mode: "list" })).toBe('1|x,y\n|q"z\n');
    expect(formatResultSet(cols, rows, { ...base, mode: "list", header: true, separator: ";", nullValue: "NULL" })).toBe('a;b\n1;x,y\nNULL;q"z\n');
    expect(formatResultSet(cols, rows, { ...base, mode: "tabs" })).toBe('1\tx,y\n\tq"z\n');
    expect(formatResultSet(cols, rows, { ...base, mode: "csv", header: true })).toBe('a,b\n1,"x,y"\n,"q""z"\n');
  });
  it("json / line / column / table / markdown", () => {
    expect(formatResultSet(cols, rows, { ...base, mode: "json" })).toBe('[{"a":1,"b":"x,y"},\n{"a":null,"b":"q\\"z"}]\n');
    expect(formatResultSet(["id", "name"], [[1, "x"]], { ...base, mode: "line" })).toBe("  id = 1\nname = x\n");
    expect(formatResultSet(cols, [[1, "xx"]], { ...base, mode: "column", header: true })).toBe("a  b\n-  --\n1  xx\n");
    expect(formatResultSet(cols, [[1, "xx"]], { ...base, mode: "table" })).toBe("+---+----+\n| a | b  |\n+---+----+\n| 1 | xx |\n+---+----+\n");
    expect(formatResultSet(cols, [[1, "x|y"]], { ...base, mode: "markdown" })).toBe("| a | b |\n| --- | --- |\n| 1 | x\\|y |\n");
  });
  it("prints nothing for an empty result and parses CSV", () => {
    expect(formatResultSet(cols, [], { ...base, mode: "list", header: true })).toBe("");
    expect(parseCsv('a,b\r\n"x,1","y ""q""\nz"\n,\n')).toEqual([["a", "b"], ["x,1", 'y "q"\nz'], ["", ""]]);
  });
});

describe("runShellSqlite", () => {
  const run = (s: ShellSqliteStorage, sql: string, extra = {}) => runShellSqlite(s, { sql, ...extra });

  it("runs multi-statement scripts and prints results", () => {
    const s = fakeStorage();
    const r = run(s, "create table t(a,b); insert into t values(1,'x'),(2,'y'); select * from t;");
    expect(r).toMatchObject({ ok: true, output: "1|x\n2|y\n", rows: 2, changes: 2 });
    expect(run(s, "select a from t where a = ?", { params: [2] }).output).toBe("2\n");
  });
  it("handles dot-commands: tables, schema, headers, mode, separator, nullvalue", () => {
    const s = fakeStorage();
    run(s, "create table t(a,b); create table u(c); insert into t values(1,NULL);");
    expect(run(s, ".tables").output).toBe("t\nu\n");
    expect(run(s, ".schema t").output).toBe("CREATE TABLE t(a,b);\n");
    expect(run(s, ".headers on\n.nullvalue NULL\n.separator ', '\nselect * from t;").output).toBe("a, b\n1, NULL\n");
    expect(run(s, ".mode json\nselect a from t").output).toBe('[{"a":1}]\n');
    expect(run(s, ".mode nope").error).toMatch(/mode should be one of/);
    expect(run(s, ".import f t").error).toMatch(/handled by the sqlite3 command/);
  });
  it(".dump emits CREATE and INSERT statements that replay", () => {
    const s = fakeStorage();
    run(s, "create table t(a,b); insert into t values(1,'it''s'),(2,NULL); create index i on t(a);");
    const dump = run(s, ".dump").output;
    expect(dump).toBe("PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t(a,b);\nINSERT INTO \"t\" VALUES(1,'it''s');\nINSERT INTO \"t\" VALUES(2,NULL);\nCREATE INDEX i on t(a);\nCOMMIT;\n");
    const s2 = fakeStorage();
    expect(run(s2, dump).ok).toBe(true);
    expect(run(s2, "select count(*) from t").output).toBe("2\n");
  });
  it("blocks ATTACH, unsafe PRAGMA, _cf_ tables and load_extension", () => {
    const s = fakeStorage();
    for (const sql of ["attach 'x' as y", "DETACH y", "pragma journal_mode=wal", "pragma writable_schema=1", "select * from _cf_KV", 'select * from main."_cf_KV"', "select load_extension('x')"]) {
      expect(run(s, sql).ok, sql).toBe(false);
    }
    expect(run(s, "create table t(a); pragma table_info(t); pragma foreign_keys=on;")).toMatchObject({ ok: true, output: "0|a||0||0\n" });
    expect(run(s, ".tables").output).toBe("t\n");
  });
  it("maps BEGIN..COMMIT onto transactionSync and never forwards transaction control", () => {
    const s = fakeStorage();
    run(s, "create table t(a)");
    expect(run(s, "begin; insert into t values(1); insert into t values(2); commit; select count(*) from t;").output).toBe("2\n");
    expect(s.log.some((q) => /^\s*(begin|commit)/i.test(q.replace(/^\s*/, "")) && !/transaction/i.test(q) && q.length < 8)).toBe(false);
    expect(run(s, "begin transaction; insert into t values(3); rollback; select count(*) from t;")).toMatchObject({ ok: true, output: "2\n" });
    expect(run(s, "begin; insert into t values(4); insert into nope values(1); commit;").ok).toBe(false);
    expect(run(s, "select count(*) from t").output).toBe("2\n");
    expect(run(s, "begin; insert into t values(5);").error).toMatch(/not committed/);
    expect(run(s, "select count(*) from t").output).toBe("2\n");
    expect(run(s, "commit").error).toMatch(/no transaction is active/);
    expect(run(s, "savepoint a").ok).toBe(false);
  });
  it("stops at the first error, keeps earlier output, and enforces readonly", () => {
    const s = fakeStorage();
    const r = run(s, "select 1; select * from missing; select 2;");
    expect(r).toMatchObject({ ok: false, output: "1\n" });
    expect(r.error).toMatch(/^Error: /);
    run(s, "create table t(a)");
    expect(run(s, "insert into t values(1)", { readonly: true }).ok).toBe(false);
    expect(run(s, "select 1", { readonly: true }).ok).toBe(true);
  });
  it("caps rows and output", () => {
    const s = fakeStorage();
    run(s, "create table t(a); with recursive c(v) as (select 1 union all select v+1 from c where v < 50) insert into t select v from c");
    const capped = run(s, "select a from t", { maxRows: 10 });
    expect(capped).toMatchObject({ ok: false, rows: 10 });
    expect(capped.error).toMatch(/row limit/);
    const big = run(s, "select printf('%.*c', 400000, 'x') from t where a < 6");
    expect(big.ok).toBe(false);
    expect(big.output.length).toBe(1024 * 1024);
    expect(big.error).toMatch(/truncated/);
  });
  it("ShellSqliteDO wraps the runner and exposes size/drop", async () => {
    const s = fakeStorage();
    let dropped = 0;
    s.deleteAll = async () => { dropped++; };
    const stub = new ShellSqliteDO({ storage: s } as never, {});
    expect(await stub.exec({ sql: "select 40+2" })).toMatchObject({ ok: true, output: "42\n" });
    expect(stub.size()).toBe(4096);
    await stub.drop();
    expect(dropped).toBe(1);
  });
});
