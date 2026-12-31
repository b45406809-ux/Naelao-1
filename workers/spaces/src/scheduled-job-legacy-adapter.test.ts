import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { readFileSync } from "node:fs";
import spacesWorker from "./index.js";

// D09.8.6 remainder: the Space-wide legacy routes (/spaces/:spaceId/scheduled-jobs) are adapters over
// the revision path. Old PATCH may not loosen a schedule without the bot owner (D09.M1.6), every job
// created through the old POST has an initial revision, and next_run_at follows cron, zone and enabled.
const secret = "scheduled-job-legacy-adapter-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const migration = readFileSync(new URL("../../../infra/migrations/0353_scheduled_job_revisions.sql", import.meta.url), "utf8");

const managers = new Set(["bot-owner", "space-admin", "space-owner"]);

function harness() {
  const db = createFakeD1([
    `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL, name TEXT, spacetype_id TEXT, config_json TEXT, product_id TEXT)`,
    `CREATE TABLE space_members (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, end_user_id TEXT NOT NULL, role TEXT NOT NULL, suspended_at TEXT)`,
    `CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, erasure_started_at TEXT, deleted_at TEXT)`,
    `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
      name TEXT NOT NULL, cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}', agent_id TEXT,
      goal TEXT, quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL, approved_actions_json TEXT NOT NULL,
      max_run_credits INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT,
      last_run_at TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0, last_error TEXT)`,
  ]);
  db.db.exec(migration);
  db.db.exec("INSERT INTO spaces VALUES ('space-1','tenant-1','active','Team','launchpad',NULL,NULL)");
  db.db.exec(`INSERT INTO space_members VALUES
    ('m1','space-1','tenant-1','space-owner','owner',NULL),
    ('m2','space-1','tenant-1','space-admin','admin',NULL),
    ('m3','space-1','tenant-1','bot-owner','member',NULL)`);
  const env = {
    PLATFORM_DB: db,
    PLATFORM_SECRET: secret,
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.includes("automation-access")) {
        const user = url.searchParams.get("user_id") ?? "";
        return managers.has(user) ? Response.json({ can_manage: true, project_id: "project-1" })
          : Response.json({ error_code: "project_access_denied", message: "denied" }, { status: 403 });
      }
      return Response.json({ accepted: true });
    } }) },
  };
  return { db, env };
}

async function call(env: unknown, method: string, path: string, user: string, body?: unknown, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-role": "product_end_user",
    "x-naelao-user-id": user, "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1"),
    ...extra,
  };
  return spacesWorker.fetch(new Request(`https://spaces.test${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), env as never, execCtx);
}

const legacy = "/spaces/space-1/scheduled-jobs";
const jobBody = {
  name: "Digest", cron_expression: "0 9 * * *", project_id: "project-1", goal: "Post the daily digest.",
  approved_actions: ["post.summary"], max_run_credits: 10,
};

async function createLegacyJob(h: ReturnType<typeof harness>, user = "space-admin", extra: Record<string, unknown> = {}) {
  const response = await call(h.env, "POST", legacy, user, { ...jobBody, ...extra });
  expect(response.status).toBe(201);
  return (await response.json() as { id: string }).id;
}

function job(h: ReturnType<typeof harness>, id: string) {
  return h.db.db.prepare("SELECT * FROM scheduled_jobs WHERE id = ?").get(id) as Record<string, unknown>;
}

function revisions(h: ReturnType<typeof harness>, id: string) {
  return h.db.db.prepare("SELECT revision_no, state, direction, author_kind FROM scheduled_job_revisions WHERE job_id = ? ORDER BY revision_no")
    .all(id) as Array<{ revision_no: number; state: string; direction: string; author_kind: string }>;
}

describe("legacy scheduled-job routes are adapters over revisions (D09.8.6)", () => {
  it("creating a job through the legacy POST records one active initial revision", async () => {
    const h = harness();
    const id = await createLegacyJob(h, "space-admin");
    expect(revisions(h, id)).toEqual([{ revision_no: 1, state: "active", direction: "initial", author_kind: "space_admin" }]);
    expect(job(h, id).active_revision_id).toEqual(expect.any(String));
  });

  it("legacy PATCH by a Space admin raising max_run_credits is refused with owner_confirmation_required", async () => {
    const h = harness();
    const id = await createLegacyJob(h);
    const response = await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { max_run_credits: 40 });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "owner_confirmation_required" });
    expect(job(h, id).max_run_credits).toBe(10);
    expect(revisions(h, id)).toHaveLength(1);
  });

  it("legacy PATCH by a Space admin tightening applies through a new active revision", async () => {
    const h = harness();
    const id = await createLegacyJob(h);
    const response = await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { max_run_credits: 5 });
    expect(response.status).toBe(200);
    expect(job(h, id).max_run_credits).toBe(5);
    expect(revisions(h, id).map((r) => [r.state, r.direction])).toEqual([["superseded", "initial"], ["active", "tighten"]]);
  });

  it("legacy PATCH cannot re-enable a paused job without the bot owner (enabling resumes runs)", async () => {
    const h = harness();
    const id = await createLegacyJob(h, "space-admin", { enabled: false });
    const response = await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { enabled: true });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "owner_confirmation_required" });
    expect(job(h, id).enabled).toBe(0);
  });

  it("maintains next_run_at: set on create, moved on a cron change, cleared on pause", async () => {
    // Fixed mid-month: on a month's last day after 09:00 the daily and monthly crons share a next run.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-10T12:00:00Z"));
    onTestFinished(() => void vi.useRealTimers());
    const h = harness();
    const id = await createLegacyJob(h);
    const created = job(h, id).next_run_at as number;
    expect(typeof created).toBe("number");
    expect(created).toBeGreaterThan(Date.now());
    // Monthly is less frequent than daily, so a Space admin may apply it (a tightening).
    const patched = await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { cron_expression: "0 9 1 * *" });
    expect(patched.status).toBe(200);
    const moved = job(h, id).next_run_at as number;
    expect(moved).not.toBe(created);
    expect(moved).toBeGreaterThan(Date.now() - 1000);
    expect(moved).toBeLessThanOrEqual(Date.now() + 31 * 24 * 60 * 60_000);
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { enabled: false })).status).toBe(200);
    expect(job(h, id).next_run_at).toBeNull();
  });

  it("a legacy PATCH that only renames does not create a revision", async () => {
    const h = harness();
    const id = await createLegacyJob(h);
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { name: "Renamed" })).status).toBe(200);
    expect(revisions(h, id)).toHaveLength(1);
    expect(job(h, id).name).toBe("Renamed");
  });
});

// D09.M7.1: what changes when the bot's schedule tool is the one writing.
describe("writes made by the bot's schedule tool", () => {
  const bot = { "x-naelao-role": "", "x-naelao-schedule-author": "bot", "x-naelao-source-message-id": "run-7" };
  // The tool sends no action grants or credit ceiling: only a Space admin may give those.
  const botJob = { name: "Digest", cron_expression: "0 9 * * *", project_id: "project-1", goal: "Post the daily digest." };

  it("records the bot and the run, and refuses the eleventh active schedule (T0-57)", async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      const made = await call(h.env, "POST", legacy, "bot-owner", botJob, bot); expect([made.status, made.status === 201 ? "" : await made.text()]).toEqual([201, ""]);
    }
    const eleventh = await call(h.env, "POST", legacy, "bot-owner", botJob, bot);
    expect(eleventh.status).toBe(409);
    expect(await eleventh.json()).toMatchObject({ error_code: "schedule_capacity_reached" });
    expect(h.db.db.prepare("SELECT DISTINCT author_kind, source_message_id FROM scheduled_job_revisions").all())
      .toEqual([{ author_kind: "bot", source_message_id: "run-7" }]);
    // A person is not held to the bot's capacity.
    expect((await call(h.env, "POST", legacy, "space-admin", jobBody)).status).toBe(201);
  });

  it("holds a loosening for the owner even when the owner's own chat asked, and applies a tightening", async () => {
    const h = harness();
    const id = ((await (await call(h.env, "POST", legacy, "bot-owner", botJob, bot)).json()) as { id: string }).id;
    h.db.db.prepare("UPDATE scheduled_jobs SET owner_user_id = 'bot-owner' WHERE id = ?").run(id);
    const looser = await call(h.env, "PATCH", `${legacy}/${id}`, "bot-owner", { cron_expression: "* * * * *" }, bot);
    expect(looser.status).toBe(202);
    expect(job(h, id).cron_expression).toBe("0 9 * * *");
    expect(revisions(h, id).at(-1)).toMatchObject({ state: "pending_confirmation", author_kind: "bot" });
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "bot-owner", { cron_expression: "0 9 1 * *" }, bot)).status).toBe(200);
    expect(job(h, id).cron_expression).toBe("0 9 1 * *");
  });

  it("lets the bot pause but never resume", async () => {
    const h = harness();
    const id = ((await (await call(h.env, "POST", legacy, "bot-owner", botJob, bot)).json()) as { id: string }).id;
    h.db.db.prepare("UPDATE scheduled_jobs SET owner_user_id = 'bot-owner' WHERE id = ?").run(id);
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "bot-owner", { enabled: false }, bot)).status).toBe(200);
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "bot-owner", { enabled: true }, bot)).status).toBe(403);
    expect(job(h, id).enabled).toBe(0);
  });

  it("acts for a Space admin, and refuses someone with no right to the schedule", async () => {
    const h = harness();
    const id = await createLegacyJob(h, "space-admin");
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "stranger", { enabled: false }, bot)).status).toBe(403);
    expect(job(h, id).enabled).toBe(1);
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "space-admin", { enabled: false }, bot)).status).toBe(200);
  });

  it("lists a waiting change for the owner to decide, and runs the schedule in its time zone", async () => {
    const h = harness();
    const made = await call(h.env, "POST", legacy, "bot-owner", { ...botJob, tz: "Africa/Nairobi" }, bot);
    const { id } = await made.json() as { id: string };
    expect((await call(h.env, "PATCH", `${legacy}/${id}`, "bot-owner", { cron_expression: "* * * * *" }, bot)).status).toBe(202);
    const listed = async (user: string) => { const res = await call(h.env, "GET", `${legacy}?project_id=project-1`, user); const text = await res.text(); expect([res.status, res.status === 200 ? "" : text]).toEqual([200, ""]); return (JSON.parse(text) as { data: Array<Record<string, any>> }).data.find((row) => row.id === id)!; };
    const mine = await listed("bot-owner");
    expect(mine).toMatchObject({ tz: "Africa/Nairobi", pending_change: { cron_expression: "* * * * *", author_kind: "bot", can_decide: true } });
    // 09:00 in Nairobi is 06:00 UTC.
    expect(new Date(mine.next_run_at).getUTCHours()).toBe(6);
    expect(mine).not.toHaveProperty("owner_user_id");
    expect((await listed("space-admin")).pending_change.can_decide).toBe(false);
    expect((await call(h.env, "POST", legacy, "bot-owner", { ...botJob, tz: "Mars/Olympus" }, bot)).status).toBe(400);
  });
});
