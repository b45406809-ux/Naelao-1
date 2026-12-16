import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import spacesWorker from "./index.js";
import { readFileSync } from "node:fs";

// The POST now writes an initial revision (D09.8.6), so the harness applies the revision schema.
const revisionMigration = readFileSync(new URL("../../../infra/migrations/0353_scheduled_job_revisions.sql", import.meta.url), "utf8");

const secret = "scheduled-job-create-route-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function harness() {
  const db = createFakeD1([
    `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL, name TEXT, spacetype_id TEXT, config_json TEXT, product_id TEXT)`,
    `CREATE TABLE space_members (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, end_user_id TEXT NOT NULL, role TEXT NOT NULL, suspended_at TEXT)`,
    `CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT)`,
    `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
      name TEXT NOT NULL, cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}', agent_id TEXT,
      goal TEXT, quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL, approved_actions_json TEXT NOT NULL,
      max_run_credits INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT)`,
  ]);
  db.db.exec(revisionMigration);
  db.db.exec("INSERT INTO spaces VALUES ('space-1','tenant-1','active','Team','launchpad',NULL,NULL)");
  db.db.exec("INSERT INTO space_members VALUES ('m1','space-1','tenant-1','owner-1','owner',NULL)");
  const doCalls: string[] = [];
  const env = {
    PLATFORM_DB: db,
    PLATFORM_SECRET: secret,
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      const url = new URL(request.url);
      doCalls.push(url.pathname);
      if (url.pathname.includes("automation-access")) return Response.json({ can_manage: true });
      return Response.json({ accepted: true });
    } }) },
  };
  return { db, doCalls, env };
}

describe("POST /spaces/:spaceId/scheduled-jobs", () => {
  it("creates a disabled job for an authorized Space owner and reports its persisted state", async () => {
    const h = harness();
    const token = await mintInternalToken(secret, "tenant-1");
    const response = await spacesWorker.fetch(new Request("https://spaces.test/spaces/space-1/scheduled-jobs", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-user-id": "owner-1",
        "x-naelao-role": "product_end_user", "x-naelao-internal-token": token },
      body: JSON.stringify({ name: "QA inert schedule", cron_expression: "0 9 * * 1", script_name: "qa-placeholder",
        project_id: "bot-1", enabled: false }),
    }), h.env as never, execCtx);

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ name: "QA inert schedule", enabled: false, project_id: "bot-1" });
    expect(h.db.db.prepare("SELECT enabled, created_by_user_id FROM scheduled_jobs").all())
      .toEqual([{ enabled: 0, created_by_user_id: "owner-1" }]);
    expect(h.doCalls).toContain("/internal/events/fire");
  });

  it("rejects non-boolean enabled values without writing", async () => {
    const h = harness();
    const response = await spacesWorker.fetch(new Request("https://spaces.test/spaces/space-1/scheduled-jobs", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-user-id": "owner-1",
        "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1") },
      body: JSON.stringify({ name: "QA invalid", cron_expression: "0 9 * * 1", script_name: "qa-placeholder",
        project_id: "bot-1", enabled: "false" }),
    }), h.env as never, execCtx);

    expect(response.status).toBe(400);
    expect(h.db.db.prepare("SELECT COUNT(*) AS count FROM scheduled_jobs").get()).toEqual({ count: 0 });
  });
});
