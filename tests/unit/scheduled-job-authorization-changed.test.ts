// D09-B10: when the owner edits a scheduled job between enqueue and dispatch, the revision fence
// skips the run. The claim is released as `skipped`, so the run history must say the same thing:
// outcome_status `authorization_changed`, not a generic `failed` that the owner reads as an error
// they caused by editing.

import { describe, it, expect } from "vitest";
import { handleAgentTick } from "../../workers/agents/src/index.js";
import type { AgentsEnv } from "../../workers/agents/src/index.js";

function makeEnv(opts: { stillAuthorized: boolean }) {
  const runInserts: Array<{ args: unknown[] }> = [];
  const jobRow = {
    id: "job-1", space_id: "space-1", tenant_id: "tenant-1", project_id: "proj-1",
    cron_expression: "* * * * *", script_name: "", params: "{}",
    agent_id: "naelao-agent", goal: "Review revenue and report anything that needs attention.",
    approved_actions_json: "[]", max_run_credits: 0,
    quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC",
    last_run_at: null, created_at: "2020-01-01 00:00:00", updated_at: "rev-1", consecutive_failures: 0,
  };
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() {
          if (/FROM spaces s WHERE s.id =/.test(sql)) return { id: "space-1" };
          if (/SELECT 1 AS current FROM scheduled_jobs/.test(sql)) return opts.stillAuthorized ? { current: 1 } : null;
          if (sql.includes("INSERT INTO scheduled_job_dispatches")) return { claim_token: "claim-1" };
          if (sql.includes("FROM scheduled_jobs")) return jobRow;
          return null;
        },
        async all() { return { results: [] }; },
        async run() {
          if (sql.includes("INSERT INTO scheduled_job_runs")) runInserts.push({ args });
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
  const env = {
    PLATFORM_SECRET: "test-secret",
    PLATFORM_DB: db,
    // D10.8.6: the plan allowance is reserved before the revision fence runs; admit it here.
    BILLING_WORKER: { async fetch() { return Response.json({ reserved: true }, { status: 201 }); } },
    NAELAO_AGENT_DO: { idFromName: (n: string) => ({ toString: () => n }), get: () => ({
      async fetch(req: Request | string) {
        const url = typeof req === "string" ? req : req.url;
        if (url.endsWith("/active-run")) return new Response(JSON.stringify({ active: false }), { status: 200 });
        return new Response(JSON.stringify({ result: { ok: true, output: "done" } }), { status: 200 });
      },
    }) },
    SPACES_WORKER: { async fetch(req: Request) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/threads")) return Response.json({ id: "thread-1" }, { status: 201 });
      if (path.endsWith("/sessions")) return Response.json({ id: "heartbeat-1" }, { status: 201 });
      return Response.json({ active: true }, { status: 200 });
    } },
    AGENT_CACHE: { async get() { return null; }, async put() {} },
    ANALYTICS: { writeDataPoint() {} },
  } as unknown as AgentsEnv;
  return { env, runInserts };
}

describe("D09-B10 revision-fence skip is recorded as authorization_changed", () => {
  it("writes outcome_status authorization_changed and not a failed run", async () => {
    const { env, runInserts } = makeEnv({ stillAuthorized: false });
    await handleAgentTick(env, { kind: "scheduled_job", spaceId: "space-1", tenantId: "tenant-1", jobId: "job-1", sweepKey: 1 } as never);

    expect(runInserts).toHaveLength(1);
    const args = runInserts[0]!.args;
    // Column order: id,job_id,space_id,tenant_id,project_id,fired_at,ok,error,duration_ms,skipped_busy,run_id,outcome_status,...
    expect(args[6]).toBe(0);
    expect(args[11]).toBe("authorization_changed");
    expect(args[7]).toBe("authorization_changed_before_dispatch");
  });
});
