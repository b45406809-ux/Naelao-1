// D10.8.6 part 2 / D09.8.11: the consumer hands a scheduled run's plan-allowance hold (`<runId>:allowance`)
// to the AgentDO. The DO settles it with the run's actual tokens; the consumer releases it only when the
// DO did not accept the run (dispatch failure) and for direct-script jobs, which make no model call.
import { describe, expect, it } from "vitest";
import { handleScheduledJobMessage, type ScheduledJobConsumerDeps } from "./scheduled-job-consumer.js";

const NOW = Date.parse("2026-12-21T10:30:00Z");
const SWEEP_KEY = Math.floor(NOW / 3_600_000);
const JOB_ID = "11111111-2222-3333-4444-555555555555";
const TENANT = "tenant-owner-1";
const SPACE = "space-1";
const RUN_ID = `scheduled-job:${JOB_ID}:${SWEEP_KEY}`;
const ALLOWANCE_RESERVATION = `${RUN_ID}:allowance`;

const GOAL_ROW = {
  id: JOB_ID, space_id: SPACE, tenant_id: TENANT, project_id: "project-1", cron_expression: "* * * * *",
  script_name: "", params: "{}", agent_id: null, goal: "Reply with: ok", approved_actions_json: "[]",
  max_run_credits: 0, quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC",
  last_run_at: NOW - 120_000, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-20T00:00:00Z",
  consecutive_failures: 0,
};
const DIRECT_ROW = { ...GOAL_ROW, goal: null, script_name: "noop.script", params: "{}" };

function fakeDb(row: typeof GOAL_ROW | typeof DIRECT_ROW) {
  const answer = (sql: string): unknown => {
    if (sql.includes("FROM scheduled_jobs WHERE id = ?") && sql.includes("SELECT id, space_id")) return row;
    if (sql.includes("SELECT 1 AS current FROM scheduled_jobs")) return { current: 1 };
    if (sql.includes("INSERT INTO scheduled_job_dispatches")) return { claim_token: "claim-1" };
    if (sql.includes("COUNT(*) AS n")) return { n: 0 };
    return null;
  };
  const db = {
    prepare(sql: string) {
      const stmt = {
        bind() { return stmt; },
        async first() { return answer(sql); },
        async run() { return { meta: { changes: 1 } }; },
        async all() { return { results: [] }; },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) { return Promise.all(stmts.map(s => s.run())); },
  };
  return db as unknown as D1Database;
}

interface Scenario {
  row?: typeof GOAL_ROW | typeof DIRECT_ROW;
  wakeAgentGoal?: () => Promise<Response>;
  fireScriptDirectly?: () => Promise<Response>;
}

function build(scenario: Scenario) {
  const row = scenario.row ?? GOAL_ROW;
  const billingPaths: string[] = [];
  const releases: Array<Record<string, unknown>> = [];
  const dispatchInputs: Array<Record<string, unknown>> = [];
  const order: string[] = [];
  const env = {
    PLATFORM_DB: fakeDb(row), PLATFORM_SECRET: "test-secret",
    BILLING_WORKER: {
      fetch: async (r: Request) => {
        const path = new URL(r.url).pathname;
        billingPaths.push(path);
        if (path.endsWith("/reservations/reserve")) {
          order.push("billing:reserve");
          return Response.json({ reserved: true }, { status: 201 });
        }
        if (path.endsWith("/reservations/release")) {
          order.push("billing:release");
          releases.push(await r.json() as Record<string, unknown>);
        }
        return Response.json({ released: true });
      },
    },
  } as unknown as Parameters<typeof handleScheduledJobMessage>[0];
  const deps = {
    now: () => NOW,
    wakePolicy: {},
    recordScheduledJobRun: async () => undefined,
    updateScheduledJobRunOutcome: async () => undefined,
    recordScheduledJobFailure: async () => undefined,
    buildWakeUpBrief: async () => null,
    isProjectRoutineEligible: async () => true,
    wakeAgentGoal: async (_env: unknown, input: Record<string, unknown>) => {
      order.push("dispatch");
      dispatchInputs.push(input);
      return scenario.wakeAgentGoal ? scenario.wakeAgentGoal() : Response.json({ ok: true }, { status: 200 });
    },
    fireScriptDirectly: async () => {
      order.push("direct");
      return scenario.fireScriptDirectly ? scenario.fireScriptDirectly()
        : Response.json({ result: { ok: true, engine: "test", tier: 1, duration_ms: 1 } }, { status: 200 });
    },
    sweepUndeliveredNotifications: async () => undefined,
    safeParse: (s: string) => JSON.parse(s),
    parseTimestampMs: (s: string) => Date.parse(s),
  } as unknown as ScheduledJobConsumerDeps;
  const message = { kind: "scheduled_job", jobId: JOB_ID, spaceId: SPACE, tenantId: TENANT } as unknown as Parameters<typeof handleScheduledJobMessage>[1];
  return {
    run: () => handleScheduledJobMessage(env, message, deps),
    order, releases, dispatchInputs, billingPaths,
  };
}

describe("D10.8.6 part 2: the scheduled run's plan hold is handed to the AgentDO", () => {
  it("(h1) passes the allowance reservation id and the run id into the goal wake", async () => {
    const t = build({});
    await t.run();
    expect(t.dispatchInputs).toHaveLength(1);
    expect(t.dispatchInputs[0]).toEqual(expect.objectContaining({
      runId: RUN_ID, allowanceReservationId: ALLOWANCE_RESERVATION,
    }));
  });

  it("(h2) does not release the hold once the AgentDO has accepted the run: the DO settles it", async () => {
    const t = build({});
    await t.run();
    expect(t.order).toEqual(["billing:reserve", "dispatch"]);
    expect(t.releases).toHaveLength(0);
  });

  it("(h3) releases the hold when the AgentDO refuses the wake before the run starts (busy)", async () => {
    const t = build({ wakeAgentGoal: async () => Response.json({ skipped: true, reason: "busy" }, { status: 409 }) });
    await t.run();
    expect(t.releases).toEqual([{ reservation_id: ALLOWANCE_RESERVATION }]);
  });

  it("(h4) releases the hold when the dispatch throws (no leaked hold)", async () => {
    const t = build({ wakeAgentGoal: async () => { throw new Error("do_unreachable"); } });
    await t.run();
    expect(t.releases).toEqual([{ reservation_id: ALLOWANCE_RESERVATION }]);
  });

  it("(h5) releases the hold for a direct-script job, which makes no model call", async () => {
    const t = build({ row: DIRECT_ROW });
    await t.run();
    expect(t.order).toEqual(["billing:reserve", "direct", "billing:release"]);
    expect(t.releases).toEqual([{ reservation_id: ALLOWANCE_RESERVATION }]);
  });
});

describe("D03.M2.3: a paused or archived bot's schedule is held", () => {
  it("records the hold once and neither wakes the bot nor counts a failure", async () => {
    const recorded: unknown[] = [];
    let failures = 0;
    let lastError: string | null = null;
    const env = { PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("SELECT error FROM scheduled_job_runs") ? (lastError ? { error: lastError } : null) : sql.includes("FROM scheduled_jobs") ? GOAL_ROW : null,
      run: async () => ({ meta: { changes: 1 } }), all: async () => ({ results: [] }),
    }) }) }, PLATFORM_SECRET: "s" } as unknown as Parameters<typeof handleScheduledJobMessage>[0];
    const deps = {
      now: () => NOW, wakePolicy: {}, isProjectRoutineEligible: async () => false,
      recordScheduledJobRun: async (_env: unknown, _row: unknown, run: { error?: string }) => { recorded.push(run); lastError = run.error ?? null; },
      recordScheduledJobFailure: async () => { failures++; }, wakeAgentGoal: async () => { throw new Error("must not wake"); },
      sweepUndeliveredNotifications: async () => undefined, safeParse: JSON.parse, parseTimestampMs: Date.parse,
    } as unknown as ScheduledJobConsumerDeps;
    const message = { kind: "scheduled_job", jobId: JOB_ID, spaceId: SPACE, tenantId: TENANT } as unknown as Parameters<typeof handleScheduledJobMessage>[1];
    await handleScheduledJobMessage(env, message, deps);
    await handleScheduledJobMessage(env, message, deps);
    expect(recorded).toEqual([expect.objectContaining({ outcomeStatus: "skipped", error: "project_not_active" })]);
    expect(failures).toBe(0);
  });
});

describe("a schedule whose maker left the Space", () => {
  it("is switched off and never woken", async () => {
    const recorded: unknown[] = [];
    const written: string[] = [];
    const env = { PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("FROM audit_log") ? { 1: 1 } : sql.includes("FROM scheduled_jobs") ? { ...GOAL_ROW, created_by_user_id: "gone" } : null,
      run: async () => { written.push(sql); return { meta: { changes: 1 } }; }, all: async () => ({ results: [] }),
    }) }) }, PLATFORM_SECRET: "s" } as unknown as Parameters<typeof handleScheduledJobMessage>[0];
    const deps = {
      now: () => NOW, wakePolicy: {}, recordScheduledJobRun: async (_env: unknown, _row: unknown, run: { error?: string }) => { recorded.push(run); },
      wakeAgentGoal: async () => { throw new Error("must not wake"); }, sweepUndeliveredNotifications: async () => undefined,
    } as unknown as ScheduledJobConsumerDeps;
    await handleScheduledJobMessage(env, { kind: "scheduled_job", jobId: JOB_ID, spaceId: SPACE, tenantId: TENANT } as unknown as Parameters<typeof handleScheduledJobMessage>[1], deps);
    expect(recorded).toEqual([expect.objectContaining({ error: "creator_left_space" })]);
    expect(written).toEqual([expect.stringContaining("SET enabled = 0")]);
  });
});
