// D10.8.6 / D09.8.11: a scheduled run reserves the owner's plan allowance before dispatch, holds it
// for the run, releases it on every exit path, and never makes a model call when refused.
import { describe, expect, it } from "vitest";
import { handleScheduledJobMessage, type ScheduledJobConsumerDeps } from "./scheduled-job-consumer.js";

const NOW = Date.parse("2026-12-21T10:30:00Z");
const SWEEP_KEY = Math.floor(NOW / 3_600_000);
const JOB_ID = "11111111-2222-3333-4444-555555555555";
const TENANT = "tenant-owner-1";
const SPACE = "space-1";
const RUN_ID = `scheduled-job:${JOB_ID}:${SWEEP_KEY}`;
const ALLOWANCE_RESERVATION = `${RUN_ID}:allowance`;

const ROW = {
  id: JOB_ID, space_id: SPACE, tenant_id: TENANT, project_id: "project-1", cron_expression: "* * * * *",
  script_name: "", params: "{}", agent_id: null, goal: "Reply with: ok", approved_actions_json: "[]",
  max_run_credits: 0, quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC",
  last_run_at: NOW - 120_000, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-20T00:00:00Z",
  consecutive_failures: 0,
};

/** A D1 stand-in that answers only the statements this path issues, and logs every write. */
function fakeDb() {
  const writes: Array<{ sql: string; args: unknown[] }> = [];
  const answer = (sql: string, args: unknown[]): unknown => {
    if (sql.includes("FROM scheduled_jobs WHERE id = ?") && sql.includes("SELECT id, space_id")) return ROW;
    if (sql.includes("SELECT 1 AS current FROM scheduled_jobs")) return { current: 1 };
    if (sql.includes("INSERT INTO scheduled_job_dispatches")) return { claim_token: "claim-1" };
    if (sql.includes("COUNT(*) AS n")) return { n: 0 };
    return null;
  };
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() { return answer(sql, args); },
        async run() { if (/^\s*(UPDATE|INSERT|DELETE)/.test(sql)) writes.push({ sql, args }); return { meta: { changes: 1 } }; },
        async all() { return { results: [] }; },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) { return Promise.all(stmts.map(s => s.run())); },
  };
  return { db: db as unknown as D1Database, writes };
}

interface BillingCall { path: string; body: Record<string, unknown> }

/** Billing worker stand-in: answers reserve with `reserveStatus`, and logs each reservation call. */
function fakeBilling(reserveStatus: 201 | 402 | "throw") {
  const calls: BillingCall[] = [];
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const body = request.method === "POST" ? await request.json().catch(() => ({})) as Record<string, unknown> : {};
    calls.push({ path, body });
    if (path.endsWith("/reservations/reserve")) {
      if (reserveStatus === "throw") throw new Error("billing_unreachable");
      if (reserveStatus === 402) return Response.json({ error_code: "quota_exceeded", window: "day", used: 1000, limit: 1000,
        requested: 1, resets_at: "2026-12-22T00:00:00Z", price_estimate: null }, { status: 402 });
      return Response.json({ reserved: true, reservation_id: body.reservation_id }, { status: 201 });
    }
    return Response.json({ released: true, settled: true, trimmed: true });
  };
  return { fetch, calls, reserves: () => calls.filter(c => c.path.endsWith("/reservations/reserve")),
    releases: () => calls.filter(c => c.path.endsWith("/reservations/release")) };
}

function build(opts: { reserveStatus: 201 | 402 | "throw"; wakeAgentGoal?: () => Promise<Response> }) {
  const { db, writes } = fakeDb();
  const billing = fakeBilling(opts.reserveStatus);
  const order: string[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const releasedClaims: Array<Record<string, unknown>> = [];
  let modelCalls = 0;
  const env = {
    PLATFORM_DB: db, PLATFORM_SECRET: "test-secret",
    BILLING_WORKER: { fetch: async (r: Request) => { order.push(`billing:${new URL(r.url).pathname.split("/").pop()}`); return billing.fetch(r); } },
  } as unknown as Parameters<typeof handleScheduledJobMessage>[0];
  const deps = {
    now: () => NOW,
    wakePolicy: {},
    recordScheduledJobRun: async (_env: unknown, _row: unknown, opts2: Record<string, unknown>) => { recorded.push(opts2); },
    updateScheduledJobRunOutcome: async () => undefined,
    recordScheduledJobFailure: async () => undefined,
    buildWakeUpBrief: async () => null,
    isProjectRoutineEligible: async () => true,
    wakeAgentGoal: async () => {
      order.push("dispatch");
      modelCalls += 1;
      return opts.wakeAgentGoal ? opts.wakeAgentGoal() : Response.json({ ok: true }, { status: 200 });
    },
    fireScriptDirectly: async () => { throw new Error("not expected"); },
    sweepUndeliveredNotifications: async () => undefined,
    safeParse: (s: string) => JSON.parse(s),
    parseTimestampMs: (s: string) => Date.parse(s),
  } as unknown as ScheduledJobConsumerDeps;
  const message = { kind: "scheduled_job", jobId: JOB_ID, spaceId: SPACE, tenantId: TENANT } as unknown as Parameters<typeof handleScheduledJobMessage>[1];
  return {
    run: () => handleScheduledJobMessage(env, message, deps),
    billing, writes, order, recorded, releasedClaims, modelCalls: () => modelCalls,
  };
}

describe("D10.8.6 plan admission for scheduled runs", () => {
  it("(a) refuses a run whose plan window is exhausted before dispatch, with the interactive reason code, and makes no model call", async () => {
    const t = build({ reserveStatus: 402 });
    await t.run();
    expect(t.modelCalls()).toBe(0);
    expect(t.order).not.toContain("dispatch");
    expect(t.recorded).toEqual([expect.objectContaining({ ok: false, outcomeStatus: "skipped_billing", error: "quota_exceeded" })]);
    expect(t.billing.reserves()).toHaveLength(1);
    expect(t.writes.some(w => w.sql.includes("UPDATE scheduled_job_dispatches") && w.args.includes("skipped"))).toBe(true);
  });

  it("(a) fails closed when the billing check cannot be completed: no dispatch, no model call", async () => {
    const t = build({ reserveStatus: "throw" });
    await t.run();
    expect(t.modelCalls()).toBe(0);
    expect(t.recorded).toEqual([expect.objectContaining({ ok: false, outcomeStatus: "failed", error: "billing_admission_unavailable" })]);
  });

  it("(b) holds a reservation before dispatch, with the service identity, and hands it to the AgentDO, which settles it", async () => {
    const t = build({ reserveStatus: 201 });
    await t.run();
    expect(t.order).toEqual(["billing:reserve", "dispatch"]);
    const [reserve] = t.billing.reserves();
    expect(reserve!.body).toEqual(expect.objectContaining({
      reservation_id: ALLOWANCE_RESERVATION, run_id: RUN_ID, space_id: SPACE, payer_id: TENANT,
      service_identity_id: `scheduled_job:${JOB_ID}`, service_authorization_revision: ROW.updated_at,
      expires_in_seconds: 7200,
    }));
    expect(Number(reserve!.body.estimated_tokens)).toBeGreaterThan(0);
    // The accepted run is settled by the AgentDO; the consumer must not release the hold itself.
    expect(t.billing.releases()).toEqual([]);
  });

  it("(b) releases the hold and records a failure when the dispatch throws (no leaked hold)", async () => {
    const t = build({ reserveStatus: 201, wakeAgentGoal: async () => { throw new Error("do_unreachable"); } });
    await t.run();
    expect(t.billing.releases()).toHaveLength(1);
    expect(t.billing.releases()[0]!.body).toEqual({ reservation_id: ALLOWANCE_RESERVATION });
  });

  it("(b) releases the hold when the run answers with a failure status", async () => {
    const t = build({ reserveStatus: 201, wakeAgentGoal: async () => Response.json({ error_code: "boom" }, { status: 500 }) });
    await t.run();
    expect(t.billing.releases()).toHaveLength(1);
  });

  it("(c) counts one reservation per scheduled run: the admission hold is the only reservation the run creates", async () => {
    const t = build({ reserveStatus: 201 });
    await t.run();
    expect(t.billing.reserves()).toHaveLength(1);
    expect(t.billing.reserves()[0]!.body.reservation_id).toBe(ALLOWANCE_RESERVATION);
    expect(t.billing.releases()).toHaveLength(0);
  });
});
