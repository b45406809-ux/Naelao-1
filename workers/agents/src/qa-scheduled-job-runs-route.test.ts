import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "tenant-lab", space = "space-lab", job = "job-lab", project = "bot-lab";
const platformSecret = "agents-qa-platform-secret", qaSecret = "agents-separate-seed-secret";

function harness() {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY,status TEXT NOT NULL,qa_lab INTEGER NOT NULL DEFAULT 0)",
    "INSERT INTO orgs VALUES('tenant-lab','active',1)",
    "INSERT INTO orgs VALUES('tenant-lab-b','active',1)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,status TEXT NOT NULL)",
    "INSERT INTO spaces VALUES('space-lab','tenant-lab','active')",
    "INSERT INTO spaces VALUES('space-lab-b','tenant-lab-b','active')",
    "CREATE TABLE scheduled_jobs(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,project_id TEXT NOT NULL,enabled INTEGER NOT NULL)",
    "INSERT INTO scheduled_jobs VALUES('job-lab','tenant-lab','space-lab','bot-lab',0)",
    "INSERT INTO scheduled_jobs VALUES('job-lab-b','tenant-lab-b','space-lab-b','bot-lab-b',0)",
    `CREATE TABLE scheduled_job_runs(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,space_id TEXT NOT NULL,tenant_id TEXT NOT NULL,
      project_id TEXT NOT NULL,fired_at INTEGER NOT NULL,ok INTEGER NOT NULL,error TEXT,duration_ms INTEGER,skipped_busy INTEGER NOT NULL DEFAULT 0,
      run_id TEXT,outcome_status TEXT NOT NULL,attempt_receipt TEXT,requested_by_user_id TEXT,seed_batch_id TEXT)`,
  ]);
  const env = { ENVIRONMENT: "staging", QA_SEED_ENABLED: "true", QA_SEED_SECRET: qaSecret, PLATFORM_SECRET: platformSecret, PLATFORM_DB: db };
  const post = async (path: string, body: unknown, overrides: { tenant?: string; tokenTenant?: string; secret?: string; enabled?: string; environment?: string; token?: boolean } = {}) => {
    const tenantId = overrides.tenant ?? tenant;
    return worker.fetch(new Request(`https://agents.test${path}`, { method: "POST", headers: {
      "content-type": "application/json", "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": overrides.token === false ? "invalid" : await mintInternalToken(platformSecret, overrides.tokenTenant ?? tenantId),
      "x-naelao-qa-seed-secret": overrides.secret ?? qaSecret,
    }, body: JSON.stringify(body) }), { ...env, ...(overrides.enabled ? { QA_SEED_ENABLED: overrides.enabled } : {}),
      ...(overrides.environment ? { ENVIRONMENT: overrides.environment } : {}) } as never, {} as never);
  };
  return { db, post };
}

const batch = { space_id: space, seed_batch_id: "history-a", rows: [
  { row_id: "run-1", job_id: job, project_id: project, fired_at: 1_700_000_000_000, outcome_status: "completed", ok: true, duration_ms: 120 },
] };

describe("Agents scheduled-job run history QA seed", () => {
  it("requires staging, both credentials and an active marked tenant", async () => {
    const h = harness();
    for (const response of [
      await h.post("/internal/qa/seed/scheduled-job-runs", batch, { token: false }),
      await h.post("/internal/qa/seed/scheduled-job-runs", batch, { secret: "wrong" }),
      await h.post("/internal/qa/seed/scheduled-job-runs", batch, { enabled: "false" }),
      await h.post("/internal/qa/seed/scheduled-job-runs", batch, { environment: "production" }),
      await h.post("/internal/qa/seed/scheduled-job-runs", batch, { tenant: "other-tenant" }),
    ]) expect(response.status).toBe(404);
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM scheduled_job_runs").get()).toEqual({ n: 0 });
  });

  it("writes only terminal history for a disabled same-Space job, retries idempotently and unseeds exactly", async () => {
    const h = harness();
    const first = await h.post("/internal/qa/seed/scheduled-job-runs", batch);
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toMatchObject({ inserted: 1, reconciled: 0 });
    await expect((await h.post("/internal/qa/seed/scheduled-job-runs", batch)).json()).resolves.toMatchObject({ inserted: 0, reconciled: 1 });
    expect(h.db.db.prepare("SELECT outcome_status,seed_batch_id,requested_by_user_id FROM scheduled_job_runs").get())
      .toEqual({ outcome_status: "completed", seed_batch_id: "history-a", requested_by_user_id: null });
    await h.post("/internal/qa/seed/scheduled-job-runs", { ...batch, seed_batch_id: "keep-b" });
    await expect((await h.post("/internal/qa/unseed/scheduled-job-runs", { space_id: space, seed_batch_id: "history-a" })).json())
      .resolves.toEqual({ seed_batch_id: "history-a", deleted: 1 });
    expect(h.db.db.prepare("SELECT seed_batch_id FROM scheduled_job_runs").get()).toEqual({ seed_batch_id: "keep-b" });
  });

  it("rejects running, malformed and enabled or cross-Space job history", async () => {
    const h = harness();
    const invalid = await h.post("/internal/qa/seed/scheduled-job-runs", { ...batch, rows: [{ ...batch.rows[0], outcome_status: "outcome_unknown", ok: false }] });
    const enabled = await h.post("/internal/qa/seed/scheduled-job-runs", { ...batch, rows: [{ ...batch.rows[0], job_id: "job-enabled" }] });
    const otherSpace = await h.post("/internal/qa/seed/scheduled-job-runs", { ...batch, rows: [{ ...batch.rows[0], project_id: "other-project" }] });
    expect(invalid.status).toBe(400);
    expect(enabled.status).toBe(404);
    expect(otherSpace.status).toBe(404);
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM scheduled_job_runs").get()).toEqual({ n: 0 });
  });

  it("rejects a valid tenant-A token against tenant B's active lab Space and job without reading or writing its history", async () => {
    const h = harness();
    const tenantBBody = { ...batch, space_id: "space-lab-b", rows: [{ ...batch.rows[0], job_id: "job-lab-b", project_id: "bot-lab-b" }] };
    const replay = await h.post("/internal/qa/seed/scheduled-job-runs", tenantBBody, { tenant: "tenant-lab-b", tokenTenant: tenant });
    expect(replay.status).toBe(404);
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM scheduled_job_runs").get()).toEqual({ n: 0 });

    const crossSpaceRead = await h.post("/internal/qa/seed/scheduled-job-runs", batch, { tenant: "tenant-lab-b" });
    expect(crossSpaceRead.status).toBe(404);
    expect(h.db.db.prepare("SELECT COUNT(*) AS n FROM scheduled_job_runs").get()).toEqual({ n: 0 });
  });
});
