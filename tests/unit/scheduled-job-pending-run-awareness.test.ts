import { describe, it, expect } from "vitest";
import { handleAgentTick } from "../../workers/agents/src/index.js";
import type { AgentsEnv } from "../../workers/agents/src/index.js";

// Phase 3 item 23/24 — "pending background run awareness" for a scheduled/cron wake. Every
// wake for a space (hourly tick, an @mention run, a channel drain) addresses the SAME
// `{spaceId}:agentId` NaelaoAgentDO instance, so a run still going when the NEXT tick fires
// would otherwise dispatch a SECOND, overlapping /script/run into that same instance. This
// drives handleAgentTick (the real dispatcher) against a DO stub that answers GET
// http://agent-do/active-run (the pre-fire check) and POST http://agent-do/script/run (the
// actual dispatch) DIFFERENTLY — the "always parse a JSON body" stubs elsewhere in this suite
// can't tell those apart, which is exactly why this is its own dedicated harness.

interface Update { id: string; last_run_at: number; consecutive_failures?: number; last_error?: string | null }

function makeEnv(opts: {
  assistantBusy?: boolean;
  activeRunThrows?: boolean;
  activeRunStatus?: number;
}): { env: AgentsEnv; calls: Array<{ url: string; method: string }>; updates: Update[] } {
  const jobRow = {
    id: "job-1", space_id: "space-1", tenant_id: "tenant-1", project_id: "proj-1",
    cron_expression: "* * * * *", script_name: "", params: "{}",
    agent_id: "naelao-agent", goal: "Review revenue and report anything that needs attention.",
    last_run_at: null, created_at: Date.now() - 86_400_000, consecutive_failures: 0,
  };
  const calls: Array<{ url: string; method: string }> = [];
  const updates: Update[] = [];

  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async first() {
          if (/FROM spaces s WHERE s.id =/.test(sql)) return { id: "space-1" };
          // The dispatch re-checks the job row still matches the snapshot it was claimed under.
          if (/SELECT 1 AS current FROM scheduled_jobs/.test(sql)) return { current: 1 };
          if (sql.includes("INSERT INTO scheduled_job_dispatches")) return { claim_token: "claim-1" };
          if (sql.includes("FROM scheduled_jobs")) return jobRow;
          return null;
        },
        async run() {
          if (/consecutive_failures = 0, last_error = NULL/.test(sql)) {
            updates.push({ id: args[1] as string, last_run_at: args[0] as number, consecutive_failures: 0, last_error: null });
          } else if (/consecutive_failures = \?, last_error = \?/.test(sql)) {
            updates.push({ id: args[4] as string, last_run_at: args[0] as number, consecutive_failures: args[1] as number, last_error: args[2] as string | null });
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };

  const agentDoStub = {
    async fetch(reqInput: Request | string, init?: RequestInit) {
      const req = typeof reqInput === "string" ? new Request(reqInput, init) : reqInput;
      const url = req.url;
      const method = req.method || "GET";
      calls.push({ url, method });
      if (url.endsWith("/active-run")) {
        if (opts.activeRunThrows) throw new Error("DO unreachable");
        return new Response(
          JSON.stringify({ active: opts.assistantBusy ?? false, run_id: opts.assistantBusy ? "run-still-going" : undefined }),
          { status: opts.activeRunStatus ?? 200 }
        );
      }
      if (url.endsWith("/script/run")) {
        return new Response(JSON.stringify({ result: { ok: true, output: "done" } }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  };

  const env = {
    PLATFORM_SECRET: "test-secret",
    PLATFORM_DB: db,
    // D10.8.6: the plan allowance is reserved before any dispatch; the billing worker admits it.
    BILLING_WORKER: { async fetch() { return Response.json({ reserved: true }, { status: 201 }); } },
    NAELAO_AGENT_DO: { idFromName: (n: string) => ({ toString: () => n }), get: () => agentDoStub },
    SPACES_WORKER: { async fetch(req: Request) {
      // A project routine first opens its structural project thread, then links the run session.
      if (new URL(req.url).pathname.endsWith("/threads")) return Response.json({ id: "thread-1" }, { status: 201 });
      if (new URL(req.url).pathname.endsWith("/sessions")) return Response.json({ id: "heartbeat-1" }, { status: 201 });
      // Project routines are eligible only while their Project is active (SpaceDO lifecycle answer).
      return Response.json({ active: true }, { status: 200 });
    } },
    AGENT_CACHE: { async get() { return null; }, async put() {} },
    ANALYTICS: { writeDataPoint() {} },
  } as unknown as AgentsEnv;

  return { env, calls, updates };
}

describe("scheduled_job dispatch — pending-run awareness", () => {
  it("skips the tick and never dispatches /script/run when the assistant is already running", async () => {
    const { env, calls, updates } = makeEnv({ assistantBusy: true });
    await handleAgentTick(env, { kind: "scheduled_job", spaceId: "space-1", tenantId: "tenant-1", jobId: "job-1" } as never);

    expect(calls.some((c) => new URL(c.url).pathname.endsWith("/active-run"))).toBe(true);
    expect(calls.some((c) => new URL(c.url).pathname.endsWith("/script/run"))).toBe(false);
    // Neither success nor failure is recorded — the row is left exactly as it was so the next
    // due tick retries against a (hopefully) free instance.
    expect(updates).toHaveLength(0);
  });

  it("dispatches normally when the assistant is free", async () => {
    const { env, calls, updates } = makeEnv({ assistantBusy: false });
    await handleAgentTick(env, { kind: "scheduled_job", spaceId: "space-1", tenantId: "tenant-1", jobId: "job-1" } as never);

    expect(calls.some((c) => new URL(c.url).pathname.endsWith("/script/run"))).toBe(true);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.consecutive_failures).toBe(0);
  });

  // Ruling: an unknown busy state fails CLOSED. Two overlapping runs on one agent instance is the
  // harm this check exists to prevent, and a skipped tick is retried by the next due sweep because
  // last_run_at is left untouched. Source: admitAutonomousWake (autonomous-wake-admission.ts).
  it("fails CLOSED (skips, no dispatch, nothing recorded) when the busy-check itself throws", async () => {
    const { env, calls, updates } = makeEnv({ activeRunThrows: true });
    await handleAgentTick(env, { kind: "scheduled_job", spaceId: "space-1", tenantId: "tenant-1", jobId: "job-1" } as never);

    expect(calls.some((c) => new URL(c.url).pathname.endsWith("/script/run"))).toBe(false);
    // An unavailable check is an infrastructure failure: recorded, never counted as a run.
    expect(updates).toHaveLength(1);
    expect(updates[0]!.last_error).toContain("active_run_status_unavailable");
  });

  it("fails CLOSED when the busy-check returns a non-ok status", async () => {
    const { env, calls, updates } = makeEnv({ activeRunStatus: 500 });
    await handleAgentTick(env, { kind: "scheduled_job", spaceId: "space-1", tenantId: "tenant-1", jobId: "job-1" } as never);

    expect(calls.some((c) => new URL(c.url).pathname.endsWith("/script/run"))).toBe(false);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.last_error).toContain("active_run_status_unavailable");
  });
});
