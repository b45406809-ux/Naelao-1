import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import spacesWorker from "./index.js";

// "Run from here": who may start a scheduled job by hand. Spaces authorizes, then forwards to the
// Agents worker's internal manual-run route (which owns idempotency and the 409 in-progress check).
const secret = "manual-run-route-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function harness(options: { projectAccess?: "allow" | "deny" } = {}) {
  const db = createFakeD1([
    `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
       name TEXT NOT NULL DEFAULT '', spacetype_id TEXT NOT NULL DEFAULT 'launchpad', config_json TEXT, product_id TEXT)`,
    `CREATE TABLE space_members (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
       end_user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', suspended_at TEXT)`,
    `CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT)`,
    `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
       project_id TEXT NOT NULL, created_by_user_id TEXT)`,
    `CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT, event_type TEXT, actor_id TEXT, actor_role TEXT, resource_type TEXT,
       resource_id TEXT, action TEXT, metadata_json TEXT, event_data TEXT, ip TEXT, user_agent TEXT, created_at TEXT)`,
  ]);
  db.db.exec(`INSERT INTO spaces (id, tenant_id, name) VALUES ('space-1', 'tenant-1', 'Team')`);
  db.db.exec(`INSERT INTO space_members (id, space_id, tenant_id, end_user_id, role) VALUES
    ('m1', 'space-1', 'tenant-1', 'owner-user', 'owner'),
    ('m2', 'space-1', 'tenant-1', 'admin-user', 'admin'),
    ('m3', 'space-1', 'tenant-1', 'creator-user', 'member'),
    ('m4', 'space-1', 'tenant-1', 'other-member', 'member')`);
  db.db.exec(`INSERT INTO scheduled_jobs VALUES ('job-1', 'space-1', 'tenant-1', 'project-1', 'creator-user'),
    ('job-legacy', 'space-1', 'tenant-1', 'project-1', NULL)`);
  const forwarded: Array<Record<string, unknown>> = [];
  const automationAccess: string[] = [];
  const env = {
    PLATFORM_SECRET: secret, ENVIRONMENT: "test", PLATFORM_DB: db,
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (input: Request | string) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      if (url.pathname.includes("/automation-access")) {
        automationAccess.push(url.searchParams.get("access") ?? "manage");
        return options.projectAccess === "deny"
          ? Response.json({ error_code: "project_access_denied" }, { status: 403 })
          : Response.json({ project_id: "project-1", can_manage: true });
      }
      return Response.json({});
    } }) },
    AGENTS_WORKER: { fetch: async (request: Request) => {
      expect(new URL(request.url).pathname).toBe("/internal/scheduled-jobs/manual-runs");
      forwarded.push(await request.json() as Record<string, unknown>);
      return Response.json({ job_id: "job-1", run_id: "scheduled-job:job-1:-5", status: "queued", replayed: false }, { status: 202 });
    } },
  };
  return { env, forwarded, automationAccess, db };
}

async function run(env: unknown, userId: string, body: Record<string, unknown>) {
  const headers = {
    "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-role": "product_end_user",
    "x-naelao-user-id": userId, "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1"),
  };
  return spacesWorker.fetch(new Request("https://spaces.test/spaces/space-1/scheduled-job-manual-runs",
    { method: "POST", headers, body: JSON.stringify(body) }), env as never, execCtx);
}

const body = (jobId = "job-1") => ({ job_id: jobId, client_request_id: "click-0001" });

describe("POST /spaces/:spaceId/scheduled-job-manual-runs", () => {
  it.each(["owner-user", "admin-user"])("lets a Space %s start any job, checked against Project management", async (user) => {
    const h = harness();
    const response = await run(h.env, user, body("job-legacy"));
    expect(response.status).toBe(202);
    expect(h.forwarded).toEqual([{ space_id: "space-1", job_id: "job-legacy", client_request_id: "click-0001", requested_by: user }]);
    expect(h.automationAccess).toEqual(["manage"]);
    // D19.8.8: a hand-started run records who started it.
    expect(h.db.db.prepare("SELECT actor_id, resource_id, action FROM audit_log").all())
      .toEqual([{ actor_id: user, resource_id: "job-legacy", action: "manual_run" }]);
  });

  it("lets the job's creator start it with read access to its Project", async () => {
    const h = harness();
    const response = await run(h.env, "creator-user", body());
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ status: "queued", run_id: "scheduled-job:job-1:-5" });
    expect(h.automationAccess).toEqual(["read"]);
  });

  it("refuses another member, a job without a recorded creator, and a non-member", async () => {
    const h = harness();
    expect((await run(h.env, "other-member", body())).status).toBe(403);
    expect((await run(h.env, "creator-user", body("job-legacy"))).status).toBe(403);
    expect((await run(h.env, "stranger", body())).status).toBe(403);
    expect(h.forwarded).toHaveLength(0);
  });

  it("refuses the creator once they can no longer see the job's Project", async () => {
    const h = harness({ projectAccess: "deny" });
    expect((await run(h.env, "creator-user", body())).status).toBe(403);
    expect(h.forwarded).toHaveLength(0);
  });

  it("requires a job id and a client request id, and 404s an unknown job", async () => {
    const h = harness();
    expect((await run(h.env, "owner-user", { job_id: "job-1" })).status).toBe(400);
    expect((await run(h.env, "owner-user", { job_id: "job-1", client_request_id: "x" })).status).toBe(400);
    expect((await run(h.env, "owner-user", body("job-nope"))).status).toBe(404);
    expect(h.forwarded).toHaveLength(0);
  });
});
