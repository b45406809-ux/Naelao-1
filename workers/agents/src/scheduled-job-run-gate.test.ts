// D09.8.10 run-start gate for the scheduled_job consumer: the runs-per-day counter is read from
// scheduled_job_runs and a run that would exceed the cap is refused before any claim or dispatch.
import { describe, expect, it } from "vitest";
import { MAX_SCHEDULED_JOB_RUN_CREDITS } from "@naelao/security";
import {
  SCHEDULED_JOB_DAILY_RUN_CAP,
  scheduledJobRunStartDecision,
  scheduledJobRunStartRules,
} from "./scheduled-job-consumer.js";

const NOW = Date.parse("2026-12-16T12:00:00Z");

function fakeDb(runsToday: number) {
  const seen: Array<{ sql: string; args: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() { seen.push({ sql, args }); return sql.includes("scheduled_job_runs") ? { n: runsToday } : null; },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, seen };
}

const row = { id: "job-1", max_run_credits: 0 } as Parameters<typeof scheduledJobRunStartRules>[0];

describe("D09.8.10 scheduled job run-start gate", () => {
  it("without a stored credit ceiling the platform maximum applies, and the daily cap is the ceiling", () => {
    const rules = scheduledJobRunStartRules(row);
    expect(rules.max_run_credits).toBe(MAX_SCHEDULED_JOB_RUN_CREDITS);
    expect(rules.max_runs_per_day).toBe(SCHEDULED_JOB_DAILY_RUN_CAP);
    expect(SCHEDULED_JOB_DAILY_RUN_CAP).toBe(1440);
  });

  it("a stored credit ceiling is carried into the rules", () => {
    expect(scheduledJobRunStartRules({ ...row, max_run_credits: 75 }).max_run_credits).toBe(75);
  });

  it("allows a run while the day's count is under the cap, counting this job's runs since UTC midnight", async () => {
    const { db, seen } = fakeDb(3);
    expect(await scheduledJobRunStartDecision(db, row, NOW)).toEqual({ allow: true });
    const count = seen.find((s) => s.sql.includes("scheduled_job_runs"));
    expect(count?.args[0]).toBe("job-1");
    expect(count?.args[1]).toBe(Date.parse("2026-12-16T00:00:00Z"));
  });

  it("refuses the run once the day's count reaches the cap", async () => {
    const { db } = fakeDb(SCHEDULED_JOB_DAILY_RUN_CAP);
    expect(await scheduledJobRunStartDecision(db, row, NOW)).toEqual({ allow: false, reason: "runs_per_day_exhausted" });
  });

  it("a missing count row is treated as zero runs, never as an unlimited pass", async () => {
    const db = { prepare: () => ({ bind() { return this; }, async first() { return null; } }) } as unknown as D1Database;
    expect(await scheduledJobRunStartDecision(db, row, NOW)).toEqual({ allow: true });
  });
});
