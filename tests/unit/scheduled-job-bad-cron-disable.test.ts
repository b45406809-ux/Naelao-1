// D09-B1: a malformed cron_expression must auto-disable after N consecutive failures.
// The enqueue catch path used to pass `consecutive_failures: 0` into recordScheduledJobFailure,
// so every sweep wrote `0 + 1` and the `>= SCHEDULED_JOB_MAX_CONSECUTIVE_FAILURES` disable was
// unreachable. This drives enqueueAgentTicks with a stateful job row so the counter must persist
// across sweeps, exactly as D1 would keep it.

import { describe, it, expect } from "vitest";
import { enqueueAgentTicks } from "../../workers/agents/src/index.js";
import type { AgentsEnv, AgentTickMessage } from "../../workers/agents/src/index.js";

interface StoredJob {
  id: string; space_id: string; tenant_id: string; project_id: string;
  cron_expression: string; last_run_at: number | null; created_at: string;
  quiet_hours_start: string | null; quiet_hours_end: string | null; quiet_hours_timezone: string;
  consecutive_failures: number; enabled: number; last_error: string | null;
}

function makeEnv(job: StoredJob) {
  const fired: Array<{ url: string; body: unknown }> = [];
  const batches: AgentTickMessage[][] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async all() {
          if (/FROM scheduled_jobs/.test(sql)) {
            const cursor = String(args[args.length - 2] ?? "");
            const rows = job.enabled === 1 && job.id > cursor ? [{ ...job }] : [];
            return { results: rows };
          }
          return { results: [] };
        },
        async first() { return null; },
        async run() {
          // recordScheduledJobFailure: SET last_run_at = ?, consecutive_failures = ?, last_error = ?, enabled = ? WHERE id = ?
          if (/UPDATE scheduled_jobs[\s\S]*consecutive_failures = \?[\s\S]*enabled = \?/.test(sql)) {
            job.last_run_at = args[0] as number;
            job.consecutive_failures = args[1] as number;
            job.last_error = args[2] as string;
            job.enabled = args[3] as number;
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
  const env = {
    PLATFORM_SECRET: "test-secret",
    PLATFORM_DB: db,
    AGENT_TICKS: { async sendBatch(messages: Array<{ body: AgentTickMessage }>) { batches.push(messages.map((m) => m.body)); } },
    SPACES_WORKER: { async fetch(reqInput: Request | string, init?: RequestInit) {
      const req = typeof reqInput === "string" ? new Request(reqInput, init) : reqInput;
      fired.push({ url: req.url, body: await req.clone().json().catch(() => null) });
      return new Response("{}", { status: 200 });
    } },
    ANALYTICS: { writeDataPoint() {} },
  } as unknown as AgentsEnv;
  return { env, fired, batches };
}

describe("D09-B1 malformed cron auto-disable", () => {
  const baseJob = (): StoredJob => ({
    id: "job-bad-cron", space_id: "space-1", tenant_id: "tenant-1", project_id: "proj-1",
    cron_expression: "not a cron", last_run_at: null, created_at: "2020-01-01 00:00:00",
    quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC",
    consecutive_failures: 0, enabled: 1, last_error: null,
  });

  it("counts consecutive failures across sweeps and disables the job on the fifth", async () => {
    const job = baseJob();
    const { env, batches } = makeEnv(job);
    for (let sweep = 1; sweep <= 4; sweep++) {
      await enqueueAgentTicks(env);
      expect(job.consecutive_failures).toBe(sweep);
      expect(job.enabled).toBe(1);
    }
    await enqueueAgentTicks(env);
    expect(job.consecutive_failures).toBe(5);
    expect(job.enabled).toBe(0);
    expect(batches.flat().filter((m) => m.kind === "scheduled_job")).toHaveLength(0);
  });

  it("emits the scheduled_job.disabled event once the job is disabled", async () => {
    const job = baseJob();
    const { env, fired } = makeEnv(job);
    for (let sweep = 0; sweep < 5; sweep++) await enqueueAgentTicks(env);
    const disabled = fired.filter((f) => JSON.stringify(f.body).includes("scheduled_job.disabled"));
    expect(disabled).toHaveLength(1);
  });
});
