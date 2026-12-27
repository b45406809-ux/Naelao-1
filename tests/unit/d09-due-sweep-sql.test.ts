// D09.8.8 / D09.8.9 — the sweep's own statements on SQLite: due selection and a spent one-shot (T0-28).
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { sweepDueScheduledJobs } from "../../workers/agents/src/scheduled-job-sweep.js";

describe("per-minute due sweep on SQLite", () => {
  it("sends the due job and switches off a one-shot that already ran instead of firing it again", async () => {
    const database = createFakeD1([
      `CREATE TABLE spaces (id TEXT PRIMARY KEY, status TEXT NOT NULL)`,
      `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT, tenant_id TEXT, project_id TEXT, cron_expression TEXT,
        tz TEXT NOT NULL DEFAULT 'UTC', params TEXT, last_run_at INTEGER, created_at TEXT, consecutive_failures INTEGER DEFAULT 0,
        quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT DEFAULT 'UTC', enabled INTEGER DEFAULT 1,
        status TEXT DEFAULT 'active', next_run_at INTEGER)`,
      `CREATE TABLE scheduled_job_dispatches (job_id TEXT, sweep_key INTEGER, status TEXT)`,
    ]);
    const db = database.db;
    db.exec(`INSERT INTO spaces VALUES ('s','active')`);
    const insert = db.prepare(`INSERT INTO scheduled_jobs (id, space_id, tenant_id, project_id, cron_expression, params, created_at)
      VALUES (?, 's', 't', 'p', '0 10 1 1 *', ?, '2027-01-01T09:00:00Z')`);
    insert.run("fresh", '{"_one_shot":true}');
    insert.run("ran", '{"_one_shot":true}');
    insert.run("odd", "not json");
    db.exec(`INSERT INTO scheduled_job_dispatches VALUES ('ran', 1, 'completed')`);
    const sent: string[] = [];
    await sweepDueScheduledJobs({ db: database as unknown as D1Database, now: Date.UTC(2027, 0, 1, 10, 0, 10), pageSize: 10,
      quiet: () => false, send: (message) => sent.push(message.jobId), broken: async (row, error) => { throw new Error(`${row.id} ${error}`); } });
    expect(sent).toEqual(["fresh", "odd"]);
    expect(db.prepare("SELECT enabled, status FROM scheduled_jobs WHERE id = 'ran'").get()).toEqual({ enabled: 0, status: "completed" });
  });

  it("runs a one-time job at run_at, not at its cron, and moves an older one-time row to run_at", async () => {
    const database = createFakeD1([
      `CREATE TABLE spaces (id TEXT PRIMARY KEY, status TEXT NOT NULL)`,
      `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT, tenant_id TEXT, project_id TEXT, cron_expression TEXT,
        tz TEXT NOT NULL DEFAULT 'UTC', params TEXT, last_run_at INTEGER, created_at TEXT, consecutive_failures INTEGER DEFAULT 0,
        quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT DEFAULT 'UTC', enabled INTEGER DEFAULT 1,
        status TEXT DEFAULT 'active', next_run_at INTEGER)`,
      `CREATE TABLE scheduled_job_dispatches (job_id TEXT, sweep_key INTEGER, status TEXT)`,
    ]);
    const db = database.db;
    db.exec(`INSERT INTO spaces VALUES ('s','active')`);
    const insert = db.prepare(`INSERT INTO scheduled_jobs (id, space_id, tenant_id, project_id, cron_expression, params, created_at)
      VALUES (?, 's', 't', 'p', ?, ?, '2027-01-01T09:00:00Z')`);
    const now = Date.UTC(2027, 0, 3, 12, 0, 10);
    // Its pinned cron passed two days ago and the job was too busy every time: it is still owed.
    insert.run("late", "0 10 1 1 *", JSON.stringify({ _one_shot: true, _run_at: Date.UTC(2027, 0, 3, 11, 45) }));
    insert.run("later", "* * * * *", JSON.stringify({ _one_shot: true, _run_at: Date.UTC(2027, 5, 1) }));
    insert.run("old", "0 10 1 6 *", '{"_one_shot":true}');
    const sent: string[] = [];
    await sweepDueScheduledJobs({ db: database as unknown as D1Database, now, pageSize: 10,
      quiet: () => false, send: (message) => sent.push(message.jobId), broken: async (row, error) => { throw new Error(`${row.id} ${error}`); } });
    expect(sent).toEqual(["late"]);
    const old = db.prepare("SELECT params, next_run_at FROM scheduled_jobs WHERE id = 'old'").get() as { params: string; next_run_at: number };
    expect(JSON.parse(old.params)._run_at).toBe(Date.UTC(2027, 5, 1, 10, 0));
    expect(old.next_run_at).toBe(Date.UTC(2027, 5, 1, 10, 0));
  });
});
