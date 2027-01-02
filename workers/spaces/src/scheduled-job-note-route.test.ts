import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import spacesWorker from "./index.js";

// A schedule's note: who may read and change it, and that a stale save loses nothing.
const secret = "schedule-note-route-secret";
const migration = readFileSync(new URL("../../../infra/migrations/0395_scheduled_job_notes.sql", import.meta.url), "utf8").replace(/^--.*$/gm, "").split(";")[0]!;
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
    migration,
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

async function call(env: unknown, userId: string, job: string, put?: Record<string, unknown>) {
  const headers = {
    "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-role": "product_end_user",
    "x-naelao-user-id": userId, "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1"),
  };
  const response = await spacesWorker.fetch(new Request(`https://spaces.test/spaces/space-1/scheduled-job-note?job_id=${job}`,
    put ? { method: "PUT", headers, body: JSON.stringify(put) } : { headers }), env as never, execCtx);
  return { status: response.status, body: await response.json() as { version: number; text: string; earlier: Array<{ text: string }> } };
}

describe("GET and PUT /spaces/:spaceId/scheduled-job-note", () => {
  it("is open to whoever made the schedule, and to nobody else, admins included", async () => {
    const h = harness();
    expect((await call(h.env, "creator-user", "job-1")).body).toMatchObject({ version: 0, text: "" });
    for (const other of ["other-member", "admin-user", "owner-user"]) {
      expect((await call(h.env, other, "job-1")).status).toBe(404);
      expect((await call(h.env, other, "job-1", { text: "x", version: 0 })).status).toBe(404);
    }
    expect((await call(h.env, "stranger", "job-1")).status).toBe(403);
    // With nobody recorded, a Space admin looks after it.
    expect((await call(h.env, "admin-user", "job-legacy")).status).toBe(200);
    expect((await call(h.env, "creator-user", "job-legacy")).status).toBe(404);
  });

  it("saves, refuses a stale save, clears, and keeps earlier versions to bring back", async () => {
    const h = harness();
    expect((await call(h.env, "creator-user", "job-1", { text: "seen: a", version: 0 })).body).toMatchObject({ version: 1, text: "seen: a" });
    const stale = await call(h.env, "creator-user", "job-1", { text: "other", version: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.text).toBe("seen: a");
    const cleared = await call(h.env, "creator-user", "job-1", { text: "", version: 1 });
    expect(cleared.body).toMatchObject({ version: 2, text: "", earlier: [{ text: "seen: a" }] });
    expect((await call(h.env, "creator-user", "job-1", { text: "y".repeat(1_001), version: 2 })).status).toBe(400);
  });
});
