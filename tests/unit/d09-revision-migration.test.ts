// D09.8.5 — migration 0353 on a database that already has schedules, and D09.M1.4 T0-11.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { parseScheduledJobRulesV1, scheduledJobGoalWarnings } from "../../packages/security/src/scheduled-job-rules.js";

const migration = readFileSync(join(__dirname, "../../infra/migrations/0353_scheduled_job_revisions.sql"), "utf8");

describe("migration 0353 on three legacy schedules", () => {
  it("gives each one active initial revision with readable rules, and keeps a paused one paused", () => {
    const db = createFakeD1([`CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, cron_expression TEXT NOT NULL, goal TEXT,
      approved_actions_json TEXT NOT NULL DEFAULT '[]', max_run_credits INTEGER NOT NULL DEFAULT 0, quiet_hours_start TEXT,
      quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL DEFAULT 'UTC', enabled INTEGER NOT NULL DEFAULT 1, created_by_user_id TEXT)`]).db;
    db.exec(`INSERT INTO scheduled_jobs VALUES
      ('plain','0 9 * * *','Summarise','[]',0,NULL,NULL,'UTC',1,'u1'),
      ('quiet','0 * * * *','Check','["gmail.send"]',12,'22:00','06:00','Europe/Paris',1,'u2'),
      ('paused','0 0 1 * *',NULL,'[]',0,NULL,NULL,'UTC',0,NULL)`);
    db.exec(migration);
    const rows = db.prepare(`SELECT j.id, j.status, j.owner_user_id, j.tz, j.next_run_at, r.revision_no, r.direction, r.state, r.rules_json
      FROM scheduled_jobs j JOIN scheduled_job_revisions r ON r.id = j.active_revision_id ORDER BY j.id`).all() as Array<Record<string, any>>;
    expect(rows.map((row) => [row.id, row.status, row.owner_user_id, row.tz, row.next_run_at, row.revision_no, row.direction, row.state])).toEqual([
      ["paused", "paused", null, "UTC", null, 1, "initial", "active"],
      ["plain", "active", "u1", "UTC", null, 1, "initial", "active"],
      ["quiet", "active", "u2", "UTC", null, 1, "initial", "active"],
    ]);
    for (const row of rows) expect([row.id, parseScheduledJobRulesV1(JSON.parse(row.rules_json)).ok]).toEqual([row.id, true]);
    const quiet = JSON.parse(rows[2]!.rules_json);
    expect([quiet.max_run_credits, quiet.allowed_actions, quiet.quiet_hours.tz]).toEqual([12, ["gmail.send"], "Europe/Paris"]);
  });
});

describe("T0-11 a limit written into the goal", () => {
  it("is flagged, and ordinary goals are not", () => {
    for (const goal of ["Email at most 3 people", "Post no more than once", "Stay within a budget", "Spend $5 a day"]) {
      expect([goal, scheduledJobGoalWarnings(goal)]).toEqual([goal, ["limit_in_instruction_text"]]);
    }
    for (const goal of ["Post a daily summary", "Check the latest orders", "", null]) expect(scheduledJobGoalWarnings(goal)).toEqual([]);
  });
});
