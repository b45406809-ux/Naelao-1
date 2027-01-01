import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { app, handleAgentTick } from "./index.js";

// "Run from here": the internal route the Spaces worker calls after authorizing the caller, and
// the queue consumer's manual branch. Real SQLite with the checked-in dispatch migrations.
const secret = "manual-run-test-secret";
const tenantId = "tenant-a", spaceId = "space-a", projectId = "project-a";
const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");

function harness(options: { enabled?: number; goal?: string | null; busy?: boolean; queueFails?: boolean } = {}) {
  const db = createFakeD1([
    `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
       name TEXT NOT NULL DEFAULT '', config_json TEXT)`,
    // Read before each run: a schedule stops once its maker has left the Space.
    `CREATE TABLE audit_log (id TEXT, tenant_id TEXT, resource_type TEXT, resource_id TEXT, event_type TEXT)`,
    `CREATE TABLE orgs (id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active', plan_tier TEXT)`,
    `CREATE TABLE scheduled_jobs (
       id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
       name TEXT NOT NULL, cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}',
       enabled INTEGER NOT NULL DEFAULT 1, last_run_at INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
       updated_at TEXT NOT NULL DEFAULT (datetime('now')), consecutive_failures INTEGER NOT NULL DEFAULT 0,
       last_error TEXT, agent_id TEXT, goal TEXT, quiet_hours_start TEXT, quiet_hours_end TEXT,
       quiet_hours_timezone TEXT NOT NULL DEFAULT 'UTC', approved_actions_json TEXT NOT NULL DEFAULT '[]',
       max_run_credits INTEGER NOT NULL DEFAULT 0, tz TEXT NOT NULL DEFAULT 'UTC')`,
    `CREATE TABLE scheduled_job_runs (
       id TEXT PRIMARY KEY, job_id TEXT NOT NULL, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
       project_id TEXT NOT NULL, fired_at INTEGER NOT NULL, ok INTEGER NOT NULL, error TEXT,
       duration_ms INTEGER, skipped_busy INTEGER NOT NULL DEFAULT 0)`,
    migration("0105_scheduled_job_dispatch_claims.sql"),
    migration("0283_scheduled_job_outcome_reconciliation.sql"),
    migration("0319_scheduled_job_manual_runs.sql"),
  ]);
  db.db.exec(`INSERT INTO orgs (id) VALUES ('${tenantId}')`);
  db.db.exec(`INSERT INTO spaces (id, tenant_id, status, name) VALUES ('${spaceId}', '${tenantId}', 'active', 'Space A')`);
  db.db.prepare(`INSERT INTO scheduled_jobs (id, space_id, tenant_id, project_id, name, cron_expression, script_name, params,
      enabled, goal, created_by_user_id, created_at, updated_at)
    VALUES ('job-1', ?, ?, ?, 'Weekly report', '0 9 * * 1', 'report.send', '{}', ?, ?, 'creator', '2026-01-01 00:00:00', 'rev-1')`)
    .run(spaceId, tenantId, projectId, options.enabled ?? 1, options.goal === undefined ? null : options.goal);
  const sent: Array<Record<string, unknown>> = [];
  const agentCalls: string[] = [];
  const sessionBodies: Array<Record<string, unknown>> = [];
  const env = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: db,
    AGENT_TICKS: { send: vi.fn(async (message: Record<string, unknown>) => {
      if (options.queueFails) throw new Error("queue down");
      sent.push(message);
    }) },
    // D10.8.6: a scheduled run reserves the owner's plan allowance before dispatch. This fixture's
    // owner is within allowance, so the reserve (and the later release) succeed.
    BILLING_WORKER: { fetch: async () => Response.json({ reserved: true, released: true }, { status: 201 }) },
    SPACES_WORKER: { fetch: async (input: Request) => {
      const path = new URL(input.url).pathname;
      if (path === "/internal/project-lifecycle") return Response.json({ active: true });
      if (path.endsWith("/threads")) return Response.json({ id: "thread-1" });
      if (path.endsWith("/sessions")) { sessionBodies.push(await input.clone().json()); return Response.json({ id: "session-1" }); }
      return Response.json({});
    } },
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (input: Request | string) => {
      const request = typeof input === "string" ? new Request(input) : input;
      const path = new URL(request.url).pathname;
      agentCalls.push(`${request.method} ${path}`);
      if (path === "/active-run") return Response.json({ active: Boolean(options.busy), ...(options.busy ? { run_id: "run-busy" } : {}) });
      if (path === "/triggers/fire") return Response.json({ result: { ok: true, engine: "test", tier: 1, duration_ms: 3 } });
      return Response.json({}, { status: 404 });
    } }) },
  };
  return { env: env as never, db, sent, agentCalls, sessionBodies };
}

async function post(env: never, body: Record<string, unknown>, token?: string) {
  return app.request("/internal/scheduled-jobs/manual-runs", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": token ?? await mintInternalToken(secret, tenantId) },
    body: JSON.stringify(body),
  }, env);
}

const request = (id = "req-00000001") => ({ space_id: spaceId, job_id: "job-1", client_request_id: id, requested_by: "creator" });

describe("Run from here — manual scheduled job runs", () => {
  it("queues one run on the scheduled dispatch path and replays the same request id without a second run", async () => {
    const h = harness();
    const first = await post(h.env, request());
    expect(first.status).toBe(202);
    const queued = await first.json() as { run_id: string; status: string; replayed: boolean };
    expect(queued).toMatchObject({ status: "queued", replayed: false });
    expect(queued.run_id).toMatch(/^scheduled-job:job-1:-\d+$/);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ kind: "scheduled_job", jobId: "job-1", spaceId, tenantId, manual: { requestedBy: "creator" } });
    expect(h.sent[0]!.sweepKey).toBeLessThan(0);

    const again = await post(h.env, request());
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ run_id: queued.run_id, replayed: true, status: "queued" });
    expect(h.sent).toHaveLength(1);
  });

  it("refuses a second run of the same job while the first is still in progress", async () => {
    const h = harness();
    expect((await post(h.env, request("req-00000001"))).status).toBe(202);
    const second = await post(h.env, request("req-00000002"));
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error_code: "scheduled_job_run_in_progress" });
    expect(h.sent).toHaveLength(1);
  });

  it("refuses while an earlier run's outcome is unknown", async () => {
    const h = harness();
    h.db.db.exec(`INSERT INTO scheduled_job_dispatches (job_id, sweep_key, claim_token, status, lease_until, created_at, updated_at, run_id)
      VALUES ('job-1', 10, 'old', 'outcome_unknown', 0, 1, 1, 'scheduled-job:job-1:10')`);
    const response = await post(h.env, request());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "scheduled_job_run_unresolved", run_id: "scheduled-job:job-1:10" });
  });

  it("refuses a paused job and a goal job whose bot is busy, without queueing", async () => {
    const paused = harness({ enabled: 0 });
    expect((await post(paused.env, request())).status).toBe(409);
    const busy = harness({ goal: "Write the weekly report", busy: true });
    const response = await post(busy.env, request());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "scheduled_job_bot_busy", active_run_id: "run-busy" });
    expect(paused.sent).toHaveLength(0);
    expect(busy.sent).toHaveLength(0);
  });

  it("is internal only and validates its input", async () => {
    const h = harness();
    expect((await post(h.env, request(), "forged")).status).toBe(403);
    expect((await post(h.env, { ...request(), client_request_id: "short" })).status).toBe(400);
    expect((await post(h.env, { ...request(), job_id: "job-missing" })).status).toBe(404);
    expect(h.sent).toHaveLength(0);
  });

  it("releases the claim when the queue is unavailable so a new request can run", async () => {
    const h = harness({ queueFails: true });
    expect((await post(h.env, request("req-00000001"))).status).toBe(503);
    const row = h.db.db.prepare("SELECT status FROM scheduled_job_dispatches WHERE job_id = 'job-1'").get() as { status: string };
    expect(row.status).toBe("failed");
  });

  it("the queue consumer runs a claimed manual job through the shared dispatch path and records who asked", async () => {
    const h = harness();
    expect((await post(h.env, request())).status).toBe(202);
    const message = h.sent[0] as never;
    await handleAgentTick(h.env, message);
    expect(h.agentCalls).toContain("POST /triggers/fire");
    // The run's chat belongs to whoever set the schedule, or nobody can open it.
    expect(h.sessionBodies).toEqual([expect.objectContaining({ end_user_id: "creator" })]);
    const run = h.db.db.prepare("SELECT outcome_status, ok, requested_by_user_id, run_id FROM scheduled_job_runs WHERE job_id = 'job-1'").get() as Record<string, unknown>;
    expect(run).toMatchObject({ outcome_status: "completed", ok: 1, requested_by_user_id: "creator" });
    const dispatch = h.db.db.prepare("SELECT status FROM scheduled_job_dispatches WHERE job_id = 'job-1'").get() as { status: string };
    expect(dispatch.status).toBe("completed");
    const job = h.db.db.prepare("SELECT last_run_at FROM scheduled_jobs WHERE id = 'job-1'").get() as { last_run_at: number | null };
    expect(job.last_run_at).not.toBeNull();

    // A redelivered message after completion is a no-op, and the finished request id replays.
    h.agentCalls.length = 0;
    await handleAgentTick(h.env, message);
    expect(h.agentCalls).not.toContain("POST /triggers/fire");
    const replay = await post(h.env, request());
    expect(await replay.json()).toMatchObject({ status: "completed", replayed: true });
    // With the first run finished, a fresh request id may start a new run.
    expect((await post(h.env, request("req-00000002"))).status).toBe(202);
  });

  it("skips a manual message whose job was paused after the request was accepted", async () => {
    const h = harness();
    expect((await post(h.env, request())).status).toBe(202);
    h.db.db.exec("UPDATE scheduled_jobs SET enabled = 0 WHERE id = 'job-1'");
    await handleAgentTick(h.env, h.sent[0] as never);
    expect(h.agentCalls).not.toContain("POST /triggers/fire");
    const dispatch = h.db.db.prepare("SELECT status FROM scheduled_job_dispatches WHERE job_id = 'job-1'").get() as { status: string };
    expect(dispatch.status).toBe("skipped");
  });
});
