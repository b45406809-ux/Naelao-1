// D09.8 step 3 / T0-45: table-driven branch test for the extracted scheduled_job consumer.
// Every outcome is driven through injected deps (spies) so each branch's persisted outcome,
// failure accounting and dispatch decision is asserted directly, without the HTTP harness.

import { describe, it, expect } from "vitest";
import { handleScheduledJobMessage, type ScheduledJobConsumerDeps, type ScheduledJobRow } from "../../workers/agents/src/scheduled-job-consumer.js";
import type { AgentsEnv, AgentTickMessage } from "../../workers/agents/src/index.js";

const NOW = Date.parse("2026-12-16T12:00:00Z");

interface Case {
  name: string;
  row: Partial<ScheduledJobRow> | null;
  stillAuthorized?: boolean;
  projectEligible?: boolean;
  fireStatus?: number;          // direct script response status (no goal)
  fireBody?: unknown;
  wakeStatus?: number;          // goal wake response status (goal rows)
  expectFire: "direct" | "goal" | "none";
  expectRunOutcome?: string;    // outcome_status passed to updateScheduledJobRunOutcome or recordScheduledJobRun
  expectSkippedBusy?: boolean;
  expectFailureRecorded?: boolean;
}

const baseRow: ScheduledJobRow = {
  id: "job-1", space_id: "space-1", tenant_id: "tenant-1", project_id: "proj-1",
  cron_expression: "* * * * *", script_name: "notifications.digest", params: "{}", last_run_at: null,
  created_at: "2020-01-01T00:00:00.000Z", updated_at: "rev-1", consecutive_failures: 0, agent_id: null, goal: null,
  quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC", approved_actions_json: "[]", max_run_credits: 0,
};

const CASES: Case[] = [
  { name: "no matching row (deleted or paused) dispatches nothing", row: null, expectFire: "none" },
  { name: "project no longer routine-eligible dispatches nothing", row: {}, projectEligible: false, expectFire: "none" },
  { name: "revision fence closed records authorization_changed", row: {}, stillAuthorized: false, expectFire: "none",
    expectRunOutcome: "authorization_changed", expectFailureRecorded: false },
  { name: "direct script ok completes", row: {}, fireStatus: 200, fireBody: { result: { ok: true } }, expectFire: "direct",
    expectRunOutcome: "completed", expectFailureRecorded: false },
  { name: "direct script 400 fails before effect and records a failure", row: {}, fireStatus: 400, fireBody: "bad params",
    expectFire: "direct", expectRunOutcome: "failed", expectFailureRecorded: true },
  { name: "direct script 409 is a skip, not a failure", row: {}, fireStatus: 409, fireBody: "busy",
    expectFire: "direct", expectRunOutcome: "skipped", expectFailureRecorded: false },
  { name: "direct script 500 is an unknown outcome, not a failure", row: {}, fireStatus: 500, fireBody: "boom",
    expectFire: "direct", expectRunOutcome: "outcome_unknown", expectFailureRecorded: false },
  { name: "goal wake ok completes the run record", row: { goal: "Review revenue" }, wakeStatus: 200,
    expectFire: "goal", expectRunOutcome: "ok", expectFailureRecorded: false },
  { name: "goal wake 409 is recorded as skipped busy", row: { goal: "Review revenue" }, wakeStatus: 409,
    expectFire: "goal", expectSkippedBusy: true, expectFailureRecorded: false },
  { name: "goal wake 500 records a failure", row: { goal: "Review revenue" }, wakeStatus: 500,
    expectFire: "goal", expectFailureRecorded: true },
];

function makeDeps(c: Case) {
  const calls = { fire: [] as string[], runRecords: [] as Array<Record<string, unknown>>, outcomes: [] as string[], failures: 0 };
  const row = c.row === null ? null : { ...baseRow, ...c.row };
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() {
          if (/SELECT 1 AS current FROM scheduled_jobs/.test(sql)) return c.stillAuthorized === false ? null : { current: 1 };
          if (sql.includes("INSERT INTO scheduled_job_dispatches")) return { claim_token: "claim-1" };
          return null;
        },
        async all() { return { results: [] }; },
        async run() { void args; return { meta: { changes: 1 } }; },
      };
      return stmt;
    },
  };
  // D10.8.6: the plan allowance is reserved before dispatch and the consumer fails closed without
  // the billing binding, so every dispatch branch needs a billing stand-in that admits the run.
  const billingWorker = { fetch: async () => Response.json({ reserved: true }, { status: 201 }) };
  const env = { PLATFORM_DB: db, PLATFORM_SECRET: "s", BILLING_WORKER: billingWorker } as unknown as AgentsEnv;

  const resp = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const deps: ScheduledJobConsumerDeps = {
    now: () => NOW,
    wakePolicy: {},
    parseTimestampMs: (raw) => (raw ? Date.parse(String(raw)) : undefined),
    safeParse: (s) => { try { return JSON.parse(s); } catch { return null; } },
    buildWakeUpBrief: async () => null,
    isProjectRoutineEligible: async () => c.projectEligible ?? true,
    fireScriptDirectly: (async () => { calls.fire.push("direct"); return resp(c.fireStatus ?? 200, c.fireBody ?? {}); }) as never,
    wakeAgentGoal: (async () => { calls.fire.push("goal"); return resp(c.wakeStatus ?? 200, { result: { ok: true, output: "Revenue reviewed." } }); }) as never,
    sweepUndeliveredNotifications: async () => {},
    recordScheduledJobRun: (async (_e: unknown, _r: unknown, opts: Record<string, unknown>) => { calls.runRecords.push(opts); }) as never,
    updateScheduledJobRunOutcome: (async (_e: unknown, _runId: string, opts: { outcomeStatus: string }) => { calls.outcomes.push(opts.outcomeStatus); }) as never,
    recordScheduledJobFailure: (async () => { calls.failures++; }) as never,
  };
  // The row lookup: the consumer reads the job row through PLATFORM_DB; supply it via a wrapper.
  const rowDb = {
    async batch(stmts: unknown[]) { return stmts.map(() => ({ meta: { changes: 1 }, results: [] })); },
    prepare(sql: string) {
      const inner = db.prepare(sql);
      if (/^\s*SELECT id, space_id, tenant_id, project_id/.test(sql)) {
        return { bind: () => ({ first: async () => row }) } as never;
      }
      return inner;
    },
  };
  (env as unknown as { PLATFORM_DB: unknown }).PLATFORM_DB = rowDb;
  return { env, deps, calls };
}

describe("scheduled_job consumer branch table (T0-45)", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const { env, deps, calls } = makeDeps(c);
      const msg = { kind: "scheduled_job", spaceId: "space-1", tenantId: "tenant-1", jobId: "job-1", sweepKey: 7 } as unknown as AgentTickMessage;
      await handleScheduledJobMessage(env, msg, deps);

      if (c.expectFire === "none") expect(calls.fire).toEqual([]);
      else expect(calls.fire).toEqual([c.expectFire]);

      if (c.expectRunOutcome && c.expectRunOutcome !== "ok") {
        const seen = [...calls.outcomes, ...calls.runRecords.map((r) => r.outcomeStatus as string)];
        expect(seen).toContain(c.expectRunOutcome);
      }
      if (c.expectRunOutcome === "ok") {
        expect(calls.runRecords.some((r) => r.ok === true)).toBe(true);
      }
      if (c.expectSkippedBusy) {
        expect(calls.runRecords.some((r) => r.skippedBusy === true)).toBe(true);
      }
      expect(calls.failures > 0).toBe(c.expectFailureRecorded === true);
    });
  }
});
