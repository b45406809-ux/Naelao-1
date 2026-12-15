import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";

const secret = "qa-scheduled-jobs-test-secret";
const schema = [
  "CREATE TABLE orgs(id TEXT PRIMARY KEY,status TEXT,qa_lab INTEGER)",
  "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT,status TEXT,product_id TEXT)",
  "CREATE TABLE space_members(id TEXT PRIMARY KEY,space_id TEXT,tenant_id TEXT,end_user_id TEXT,role TEXT,suspended_at TEXT)",
  "CREATE TABLE product_end_users(product_space_id TEXT,end_user_id TEXT,erasure_started_at TEXT,deleted_at TEXT)",
  `CREATE TABLE scheduled_jobs (
    id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL,
    cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}', agent_id TEXT, goal TEXT,
    quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL, approved_actions_json TEXT NOT NULL,
    max_run_credits INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT
  )`,
];

function harness(enabled = "true") {
  const fake = createFakeD1(schema);
  fake.db.exec("INSERT INTO orgs VALUES('tenant-1','active',1)");
  fake.db.exec("INSERT INTO spaces VALUES('space-1','tenant-1','active','space-1')");
  fake.db.exec("INSERT INTO space_members VALUES('m1','space-1','tenant-1','owner-1','owner',NULL)");
  const calls: string[] = [];
  const stub = { async fetch(request: Request) { calls.push(new URL(request.url).pathname); return Response.json({ allowed: true }); } };
  const env = {
    PLATFORM_DB: fake, PLATFORM_SECRET: secret, ENVIRONMENT: "staging", QA_SEED_ENABLED: enabled, QA_SEED_SECRET: "qa-secret",
    SPACE_DO: { idFromName: (name: string) => name, get: () => stub },
  };
  const request = async (path: string, body: unknown, qaSecret = "qa-secret") => worker.fetch(new Request("https://spaces.test" + path, {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1"), "x-naelao-qa-seed-secret": qaSecret },
    body: JSON.stringify(body),
  }), env as never, {} as never);
  return { fake, calls, request };
}

const batch = { space_id: "space-1", owner_user_id: "owner-1", seed_batch_id: "enterprise-jobs-1",
  rows: [{ row_id: "job-a", project_id: "bot-a", name: "Fixture A", cron_expression: "0 9 * * 1", created_at: "2025-01-01T00:00:00.000Z" },
    { row_id: "job-b", project_id: "bot-a", name: "Fixture B", cron_expression: "0 9 * * 1", created_at: "2025-01-02T00:00:00.000Z" }] };

describe("Spaces QA scheduled job seed route", () => {
  it("gates on QA secret, seeds idempotently through the shared DAO, and unseeds exact lab batch", async () => {
    const h = harness();
    expect((await h.request("/internal/qa/seed/scheduled-jobs", batch, "wrong")).status).toBe(404);
    const first = await h.request("/internal/qa/seed/scheduled-jobs", batch);
    expect(first.status, await first.clone().text()).toBe(200);
    expect(await first.json()).toMatchObject({ inserted: 2, reconciled: 0, enabled: false });
    const second = await h.request("/internal/qa/seed/scheduled-jobs", batch);
    expect(await second.json()).toMatchObject({ inserted: 0, reconciled: 2, enabled: false });
    expect(h.fake.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE enabled=1").get()).toEqual({ n: 0 });
    expect(h.fake.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE seed_batch_id='enterprise-jobs-1'").get()).toEqual({ n: 2 });
    const removed = await h.request("/internal/qa/unseed/scheduled-jobs", { ...batch, rows: undefined });
    expect(await removed.json()).toMatchObject({ deleted: 2 });
    expect(h.fake.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs").get()).toEqual({ n: 0 });
    expect(h.calls).toHaveLength(2);
  });

  it("cannot remove a batch after one of its schedules has been enabled", async () => {
    const h = harness();
    await h.request("/internal/qa/seed/scheduled-jobs", batch);
    h.fake.db.exec("UPDATE scheduled_jobs SET enabled=1 WHERE id=(SELECT id FROM scheduled_jobs LIMIT 1)");
    const response = await h.request("/internal/qa/unseed/scheduled-jobs", { ...batch, rows: undefined });
    expect(response.status).toBe(409);
    expect(h.fake.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs").get()).toEqual({ n: 2 });
  });
});
