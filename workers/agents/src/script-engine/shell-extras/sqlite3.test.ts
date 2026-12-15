import { createRequire } from "node:module";
import { Bash, InMemoryFs, defineCommand } from "just-bash/browser";
import { describe, expect, it } from "vitest";
import { createSqlite3Command, type Sqlite3Backend } from "./sqlite3.js";
import { runShellSqlite, type ShellSqliteStorage } from "../../do/ShellSqliteDO.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function fakeStorage(): ShellSqliteStorage {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(query: string, ...bindings: unknown[]) {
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
    async deleteAll() { /* unused */ },
  };
}

function setup(files: Record<string, string> = {}) {
  const dbs = new Map<string, ShellSqliteStorage>();
  const opened: string[] = [];
  const dropped: string[] = [];
  const open = (path: string): Sqlite3Backend => {
    opened.push(path);
    if (!dbs.has(path)) dbs.set(path, fakeStorage());
    return { exec: async (input) => runShellSqlite(dbs.get(path)!, input), drop: async () => { dropped.push(path); dbs.delete(path); } };
  };
  const fs = new InMemoryFs(files);
  const bash = new Bash({ fs, cwd: "/", customCommands: [createSqlite3Command(defineCommand, open)] });
  return { bash, fs, opened, dropped, dbs };
}

describe("sqlite3 command", () => {
  it("runs SQL from args and writes a marker file", async () => {
    const { bash, fs, opened } = setup();
    const r = await bash.exec(`sqlite3 app.db "create table t(a,b); insert into t values(1,'x'); select * from t;"`);
    expect(r).toMatchObject({ stdout: "1|x\n", stderr: "", exitCode: 0 });
    expect(opened).toEqual(["/app.db"]);
    expect(await fs.readFile("/app.db")).toContain("SQLite format 3");
    expect((await bash.exec("sqlite3 app.db 'select count(*) from t' && ls app.db")).stdout).toBe("1\napp.db\n");
  });
  it("supports -json, -header -csv, -separator, -nullvalue and multiple SQL args", async () => {
    const { bash } = setup();
    await bash.exec(`sqlite3 app.db "create table t(a,b); insert into t values(1,'x'),(2,NULL)"`);
    expect((await bash.exec(`sqlite3 -json app.db 'select * from t'`)).stdout).toBe('[{"a":1,"b":"x"},\n{"a":2,"b":null}]\n');
    expect((await bash.exec(`sqlite3 -header -csv app.db 'select * from t'`)).stdout).toBe("a,b\n1,x\n2,\n");
    expect((await bash.exec(`sqlite3 -separator ';' -nullvalue N app.db 'select * from t'`)).stdout).toBe("1;x\n2;N\n");
    expect((await bash.exec(`sqlite3 app.db 'select 1' 'select 2 -- c'`)).stdout).toBe("1\n2\n");
    expect((await bash.exec(`sqlite3 -cmd '.headers on' -column app.db 'select * from t'`)).stdout).toBe("a  b\n-  -\n1  x\n2\n");
  });
  it("reads SQL from heredoc, pipe and redirected file; dot-commands work", async () => {
    const { bash } = setup({ "/q.sql": "select 'from file';\n" });
    const heredoc = await bash.exec(`sqlite3 app.db <<'SQL'\ncreate table t(a);\ninsert into t values(7);\n.tables\n.mode json\nselect a from t;\nSQL`);
    expect(heredoc.stdout).toBe('t\n[{"a":7}]\n');
    expect((await bash.exec(`echo "select a+1 from t;" | sqlite3 app.db`)).stdout).toBe("8\n");
    expect((await bash.exec(`sqlite3 app.db < /q.sql`)).stdout).toBe("from file\n");
    expect((await bash.exec(`sqlite3 app.db ".schema"`)).stdout).toBe("CREATE TABLE t(a);\n");
  });
  it(".import --csv creates a table from the header row, and inserts into an existing one", async () => {
    const { bash } = setup({ "/d.csv": 'id,name\n1,"Smith, J"\n2,Lee\n', "/p.txt": "5|five\n6|six\n" });
    const r = await bash.exec(`sqlite3 app.db ".import --csv d.csv people" "select * from people order by id"`);
    expect(r).toMatchObject({ stdout: "1|Smith, J\n2|Lee\n", exitCode: 0 });
    await bash.exec(`sqlite3 app.db "create table n(id,w)" ".import p.txt n"`);
    expect((await bash.exec(`sqlite3 app.db 'select * from n'`)).stdout).toBe("5|five\n6|six\n");
    expect((await bash.exec(`sqlite3 app.db ".import --csv --skip 1 d.csv n" "select count(*) from n"`)).stdout).toBe("4\n");
    expect((await bash.exec(`sqlite3 app.db ".import missing.csv n"`)).exitCode).toBe(1);
  });
  it(".read inlines a script; settings persist across an .import boundary", async () => {
    const { bash } = setup({ "/s.sql": "create table t(a);\ninsert into t values(1);\n", "/d.csv": "9\n" });
    const r = await bash.exec(`sqlite3 app.db ".mode csv" ".headers on" ".read s.sql" ".import d.csv t" "select * from t"`);
    expect(r.stdout).toBe("a\n1\n9\n");
  });
  it(":memory: / no DB use an ephemeral scope that is dropped; errors give exit 1", async () => {
    const { bash, opened, dropped, dbs } = setup();
    expect((await bash.exec(`sqlite3 :memory: "create table t(a); insert into t values(3); select * from t"`)).stdout).toBe("3\n");
    expect((await bash.exec(`echo "select 1+1" | sqlite3`)).stdout).toBe("2\n");
    expect(dropped).toEqual(opened);
    expect(dbs.size).toBe(0);
    const bad = await bash.exec(`sqlite3 app.db "select * from nope"`);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toMatch(/^Error:/);
    expect((await bash.exec(`sqlite3 app.db "attach 'x' as y"`)).exitCode).toBe(1);
  });
  it("handles -readonly, -version and unknown options", async () => {
    const { bash } = setup();
    expect((await bash.exec("sqlite3 -readonly missing.db 'select 1'")).exitCode).toBe(1);
    await bash.exec(`sqlite3 app.db "create table t(a)"`);
    expect((await bash.exec(`sqlite3 -readonly app.db "insert into t values(1)"`)).exitCode).toBe(1);
    expect((await bash.exec("sqlite3 -version")).stdout).toMatch(/SQLite/);
    expect((await bash.exec("sqlite3 -bogus x")).stderr).toMatch(/unknown option/);
    expect((await bash.exec("sqlite3 nodir/app.db 'select 1'")).exitCode).toBe(1);
  });
});
