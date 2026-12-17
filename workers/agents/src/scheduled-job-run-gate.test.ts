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

// D09.8.10 action gate wiring: every tool action of a scheduled run is checked against the exact
// approved grants of its job revision before it runs, and a denial never reaches the tool.
import { runScriptLoop } from "./script-engine/loop.js";
import { vi } from "vitest";
import { scheduledJobActionDecision } from "./scheduled-job-consumer.js";

describe("D09.8.10 scheduled job action gate (tool dispatch)", () => {
  const grants = { approvedActions: ["web.search"], maxRunCredits: 20 };

  it("allows only the approved actions of the revision and default-denies everything else", () => {
    expect(scheduledJobActionDecision(grants, "web.search")).toEqual({ allow: true });
    expect(scheduledJobActionDecision(grants, "stripe.charge")).toEqual({ allow: false, reason: "action_not_allowed" });
    expect(scheduledJobActionDecision({ approvedActions: [], maxRunCredits: 20 }, "web.search"))
      .toEqual({ allow: false, reason: "action_not_allowed" });
  });

  it("refuses a denied tool action inside the real tool loop, before the tool runs", async () => {
    const tools = {
      find: vi.fn(async () => []),
      availableOperations: () => ["web.search", "stripe.charge"],
      disclosureGroups: () => [],
      activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      isPlannerReadOnlyOperation: () => false,
      run: vi.fn(async () => ({ ok: true, output: "done", tier: 1, duration_ms: 1, tokens_used: 0 })),
      create: vi.fn(), update: vi.fn(),
      skillLibrary: { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 1 })), exists: vi.fn(async () => false) },
    };
    const decisions = [
      { action: "run", name: "web.search", params: { query: "x" } },
      { action: "run", name: "stripe.charge", params: { amount: 1 } },
      { action: "answer", text: "ok" },
    ];
    const reasoner = { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) };
    await runScriptLoop({ hitlGateway: { requestApproval: vi.fn() } } as never, tools as never, reasoner as never, [], {
      goal: "x", maxSteps: 5,
      authorizeAction: async (name: string) => scheduledJobActionDecision(grants, name),
    });
    expect(tools.run.mock.calls.map(call => call[0])).toEqual(["web.search"]);
  });
});
