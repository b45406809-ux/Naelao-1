import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { readFileSync } from "node:fs";
import spacesWorker from "../index.js";

// D09.8.6 / D09.M1.2, M1.6, M7.3: scheduled-job revisions over the Project-scoped schedules API.
// T0-15 bot-authored or owner loosen -> pending, active unchanged; T0-16 owner approve -> active,
// idempotent; T0-17 Space admin raising max_run_credits -> 403 owner_confirmation_required;
// T0-58 member who owns the bot can create; T0-59 job id from another Project/tenant -> 404;
// T0-6 approve a pending revision whose parent is no longer active -> 409 revision_stale.
const secret = "scheduled-job-revisions-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const migration = readFileSync(new URL("../../../../infra/migrations/0353_scheduled_job_revisions.sql", import.meta.url), "utf8");

// Who may manage project-1 in the Space-side automation check (SpaceDO stub stands in for it).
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
      created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT)`,
  ]);
  db.db.exec(migration);
  db.db.exec("INSERT INTO spaces VALUES ('space-1','tenant-1','active','Team','launchpad',NULL,NULL)");
  db.db.exec("INSERT INTO spaces VALUES ('space-2','tenant-2','active','Other','launchpad',NULL,NULL)");
  db.db.exec(`INSERT INTO space_members VALUES
    ('m1','space-1','tenant-1','space-owner','owner',NULL),
    ('m2','space-1','tenant-1','space-admin','admin',NULL),
    ('m3','space-1','tenant-1','bot-owner','member',NULL),
    ('m4','space-1','tenant-1','other-member','member',NULL)`);
  const doCalls: string[] = [];
  const env = {
    PLATFORM_DB: db,
    PLATFORM_SECRET: secret,
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      const url = new URL(request.url);
      doCalls.push(url.pathname);
      if (url.pathname.includes("automation-access")) {
        const user = url.searchParams.get("user_id") ?? "";
        return managers.has(user) || user === "bot-owner" ? Response.json({ can_manage: true, project_id: "project-1" })
          : Response.json({ error_code: "project_access_denied", message: "denied" }, { status: 403 });
      }
      return Response.json({ accepted: true });
    } }) },
  };
  return { db, doCalls, env };
}

async function call(env: unknown, method: string, path: string, user: string, body?: unknown, tenant = "tenant-1") {
  const headers: Record<string, string> = {
    "content-type": "application/json", "x-naelao-tenant-id": tenant, "x-naelao-role": "product_end_user",
    "x-naelao-user-id": user, "x-naelao-internal-token": await mintInternalToken(secret, tenant),
  };
  return spacesWorker.fetch(new Request(`https://spaces.test${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), env as never, execCtx);
}

const base = "/spaces/space-1/projects/project-1/schedules";
const createBody = {
  name: "Digest", cron_expression: "0 9 * * *", goal: "Post the daily digest.", approved_actions: ["post.summary"],
  max_run_credits: 10, enabled: false,
};

async function createJob(h: ReturnType<typeof harness>, user = "bot-owner") {
  const response = await call(h.env, "POST", base, user, createBody);
  expect(response.status).toBe(201);
  const created = await response.json() as { id: string };
  return created.id;
}

function row(h: ReturnType<typeof harness>, jobId: string) {
  return h.db.db.prepare("SELECT * FROM scheduled_jobs WHERE id = ?").get(jobId) as Record<string, unknown>;
}

describe("scheduled-job revisions (D09.8.6)", () => {
  it("T0-58: a member who owns the bot can create a schedule, with one active initial revision", async () => {
    const h = harness();
    const id = await createJob(h, "bot-owner");
    const job = row(h, id);
    expect(job.owner_user_id).toBe("bot-owner");
    expect(job.active_revision_id).toEqual(expect.any(String));
    const revision = h.db.db.prepare("SELECT state, direction, author_kind FROM scheduled_job_revisions WHERE id = ?").get(job.active_revision_id as string) as Record<string, string>;
    expect(revision).toEqual({ state: "active", direction: "initial", author_kind: "owner" });
  });

  it("refuses a plain member who does not own or manage the bot", async () => {
    const h = harness();
    const response = await call(h.env, "POST", base, "other-member", createBody);
    expect(response.status).toBe(403);
  });

  it("T0-15: a bot owner loosening a limit creates a pending revision and leaves the active rules in force", async () => {
    const h = harness();
    const id = await createJob(h);
    const before = row(h, id);
    const response = await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 40 });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ direction: "loosen", state: "pending_confirmation" });
    const after = row(h, id);
    expect(after.active_revision_id).toBe(before.active_revision_id);
    expect(after.max_run_credits).toBe(10);
    expect(after.pending_revision_id).toEqual(expect.any(String));
  });

  it("T0-16: owner approve makes the pending revision active, supersedes the old one, and is idempotent", async () => {
    const h = harness();
    const id = await createJob(h);
    const pending = await (await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 40 })).json() as { revision_id: string };
    const approve = `${base}/${id}/revisions/${pending.revision_id}/approve`;
    const first = await call(h.env, "POST", approve, "bot-owner");
    expect(first.status).toBe(200);
    const second = await call(h.env, "POST", approve, "bot-owner");
    expect(second.status).toBe(200);
    const job = row(h, id);
    expect(job.active_revision_id).toBe(pending.revision_id);
    expect(job.pending_revision_id).toBeNull();
    expect(job.max_run_credits).toBe(40);
    const states = h.db.db.prepare("SELECT state, decided_by FROM scheduled_job_revisions WHERE job_id = ? ORDER BY revision_no").all(id);
    expect(states.map((r) => (r as { state: string }).state)).toEqual(["superseded", "active"]);
    expect((states[1] as { decided_by: string }).decided_by).toBe("bot-owner");
  });

  it("T0-17: a Space admin raising max_run_credits is refused with owner_confirmation_required", async () => {
    const h = harness();
    const id = await createJob(h);
    const response = await call(h.env, "PATCH", `${base}/${id}`, "space-admin", { max_run_credits: 40 });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "owner_confirmation_required" });
    expect(row(h, id).max_run_credits).toBe(10);
  });

  it("a Space admin may tighten immediately, and the tightening is recorded as the admin's revision", async () => {
    const h = harness();
    const id = await createJob(h);
    const response = await call(h.env, "PATCH", `${base}/${id}`, "space-admin", { max_run_credits: 5 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ direction: "tighten", state: "active" });
    expect(row(h, id).max_run_credits).toBe(5);
    const latest = h.db.db.prepare("SELECT author_kind, author_user_id FROM scheduled_job_revisions WHERE job_id = ? AND state = 'active'").get(id) as Record<string, string>;
    expect(latest).toEqual({ author_kind: "space_admin", author_user_id: "space-admin" });
  });

  it("T0-6: approving a pending revision whose parent is no longer active is refused with revision_stale", async () => {
    const h = harness();
    const id = await createJob(h);
    const pending = await (await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 40 })).json() as { revision_id: string };
    // The owner tightens first; that becomes the active revision and the pending one is now stale.
    expect((await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 3 })).status).toBe(200);
    const response = await call(h.env, "POST", `${base}/${id}/revisions/${pending.revision_id}/approve`, "bot-owner");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "revision_stale" });
    expect(row(h, id).max_run_credits).toBe(3);
  });

  it("only the bot owner can approve or reject; a Space admin cannot", async () => {
    const h = harness();
    const id = await createJob(h);
    const pending = await (await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 40 })).json() as { revision_id: string };
    expect((await call(h.env, "POST", `${base}/${id}/revisions/${pending.revision_id}/approve`, "space-admin")).status).toBe(403);
    const rejected = await call(h.env, "POST", `${base}/${id}/revisions/${pending.revision_id}/reject`, "bot-owner");
    expect(rejected.status).toBe(200);
    expect(row(h, id).pending_revision_id).toBeNull();
    expect(row(h, id).max_run_credits).toBe(10);
  });

  it("T0-59: a job id from another Project or another tenant is not found", async () => {
    const h = harness();
    const id = await createJob(h);
    const otherProject = await call(h.env, "PATCH", `/spaces/space-1/projects/project-2/schedules/${id}`, "bot-owner", { max_run_credits: 1 });
    expect(otherProject.status).toBe(404);
    const otherTenant = await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 1 }, "tenant-2");
    expect(otherTenant.status).not.toBe(200);
    expect(row(h, id).max_run_credits).toBe(10);
  });

  it("refuses a non-integer or oversized credit ceiling as a bad request", async () => {
    const h = harness();
    const id = await createJob(h);
    for (const max_run_credits of [1e12, -1, 1.5, "10"]) {
      const response = await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits });
      expect(response.status).toBe(400);
    }
    expect(row(h, id).max_run_credits).toBe(10);
  });

  it("T0-4 property: 200 random edits keep one active revision, at most one pending, and monotonic revision numbers", async () => {
    const h = harness();
    const id = await createJob(h);
    let seed = 20261216;
    const next = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const crons = ["0 9 * * *", "*/15 * * * *", "0 */4 * * *", "30 8 * * 1-5", "0 0 1 * *"];
    const actions = [["post.summary"], ["post.summary", "email.send"], [], ["email.send"]];
    const statuses = new Map<number, number>();
    for (let step = 0; step < 200; step++) {
      const actor = next(2) === 0 ? "bot-owner" : "space-admin";
      const body: Record<string, unknown> = {};
      if (next(3) === 0) body.max_run_credits = 1 + next(60);
      if (next(4) === 0) body.cron_expression = crons[next(crons.length)];
      if (next(4) === 0) body.goal = `Digest variant ${next(5)}`;
      if (next(4) === 0) body.approved_actions = actions[next(actions.length)];
      if (Object.keys(body).length === 0) body.max_run_credits = 1 + next(60);
      const response = await call(h.env, "PATCH", `${base}/${id}`, actor, body);
      statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
      expect([200, 202, 403, 409]).toContain(response.status);

      const job = row(h, id);
      const all = h.db.db.prepare("SELECT id, revision_no, state FROM scheduled_job_revisions WHERE job_id = ? ORDER BY revision_no").all(id) as Array<{ id: string; revision_no: number; state: string }>;
      const active = all.filter((r) => r.state === "active");
      const pending = all.filter((r) => r.state === "pending_confirmation");
      expect(active).toHaveLength(1);
      expect(active[0]!.id).toBe(job.active_revision_id);
      expect(pending.length).toBeLessThanOrEqual(1);
      expect(job.pending_revision_id ?? null).toBe(pending[0]?.id ?? null);
      all.forEach((r, index) => expect(r.revision_no).toBe(index + 1));
    }
    // The walk must exercise both the applied and the held paths, or the property says little.
    expect(statuses.get(200) ?? 0).toBeGreaterThan(0);
    expect(statuses.get(202) ?? 0).toBeGreaterThan(0);
  });

  it("T0-5 concurrent edits from the same parent: the loser gets 409 revision_conflict and nothing is half-written", async () => {
    const h = harness();
    const id = await createJob(h);
    // Request A reads the active revision, then the owner's edit commits before A's batch runs.
    // A's batch must then fail its precondition and change nothing.
    let armed = true;
    let rivalStatus = 0;
    const racingDb = new Proxy(h.env.PLATFORM_DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (armed && sql === "SELECT * FROM scheduled_job_revisions WHERE id = ?") {
              armed = false;
              return { bind: (...args: unknown[]) => { const bound = stmt.bind(...args); return {
                first: async () => {
                  const stale = await bound.first();
                  const rival = await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { max_run_credits: 3 });
                  rivalStatus = rival.status;
                  return stale;
                },
              }; } };
            }
            return stmt;
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const racingEnv = { ...h.env, PLATFORM_DB: racingDb };
    const loser = await call(racingEnv, "PATCH", `${base}/${id}`, "space-admin", { max_run_credits: 4 });
    expect(rivalStatus).toBe(200);
    expect(loser.status).toBe(409);
    expect(await loser.json()).toMatchObject({ error_code: "revision_conflict" });
    const all = h.db.db.prepare("SELECT state FROM scheduled_job_revisions WHERE job_id = ?").all(id) as Array<{ state: string }>;
    expect(all.filter((r) => r.state === "active")).toHaveLength(1);
    expect(all.map((r) => r.state).sort()).toEqual(["active", "superseded"]);
    expect(row(h, id).max_run_credits).toBe(3);
  });
});

// D09.M5.3: the recipient list is written as addresses and stored as hashes; widening it needs approval.
describe("outgoing message limits (D09.8.10)", () => {
  const outbound = { channels: ["email"], max_messages_per_run: 1, max_messages_per_day: 2, recipients: ["Ann@Example.com"] };
  const storedRules = (h: ReturnType<typeof harness>, id: unknown) => (h.db.db.prepare("SELECT rules_json FROM scheduled_job_revisions WHERE id = ?")
    .get(id as string) as { rules_json: string }).rules_json;

  it("stores hashes only, rejects a non-address, and holds a wider list for approval", async () => {
    const h = harness();
    expect((await call(h.env, "POST", base, "bot-owner", { ...createBody, outbound: { ...outbound, recipients: ["bob"] } })).status).toBe(400);
    const created = await call(h.env, "POST", base, "bot-owner", { ...createBody, outbound });
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const rules = storedRules(h, row(h, id).active_revision_id);
    expect(rules).not.toContain("example.com");
    expect((JSON.parse(rules) as { outbound: { recipient_allowlist: string[] } }).outbound.recipient_allowlist).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    const wider = await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { outbound: { ...outbound, recipients: ["ann@example.com", "eve@example.com"] } });
    expect(wider.status).toBe(202);
    expect(storedRules(h, row(h, id).active_revision_id)).toBe(rules);
  });

  it("keeps the limits given through the Space's own create route, and creates nothing for a bad one", async () => {
    const h = harness();
    const create = async (limits: unknown) => spacesWorker.fetch(new Request("https://spaces.test/spaces/space-1/scheduled-jobs", { method: "POST", headers: {
      "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-user-id": "bot-owner",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1"),
    }, body: JSON.stringify({ name: "n", cron_expression: "0 9 * * *", goal: "g", project_id: "project-1", outbound: limits }) }), h.env as never, execCtx);
    const jobs = () => (h.db.db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs").get() as { n: number }).n;
    const before = jobs();
    expect((await create({ recipients: ["bob"] })).status).toBe(400);
    expect((await create({ max_messages_per_run: -1 })).status).toBe(400);
    expect(jobs()).toBe(before);
    const created = await create(outbound);
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: string };
    const stored = JSON.parse(storedRules(h, row(h, id).active_revision_id)) as { outbound: { recipient_allowlist: string[]; max_messages_per_day: number } };
    expect(stored.outbound.recipient_allowlist).toHaveLength(1);
    expect(stored.outbound.max_messages_per_day).toBe(2);
  });

  it("changes one limit without dropping the others, and reports limits as counts", async () => {
    const h = harness();
    const created = await call(h.env, "POST", base, "bot-owner", { ...createBody, outbound });
    const { id } = await created.json() as { id: string };
    expect((await call(h.env, "PATCH", `${base}/${id}`, "bot-owner", { outbound: { max_messages_per_day: 1 } })).status).toBe(200);
    const stored = JSON.parse(storedRules(h, row(h, id).active_revision_id)) as { outbound: { recipient_allowlist: string[]; max_messages_per_run: number } };
    expect(stored.outbound.recipient_allowlist).toHaveLength(1);
    expect(stored.outbound.max_messages_per_run).toBe(1);
    const listed = await (await call(h.env, "GET", `/spaces/space-1/projects/project-1/schedules/${id}/revisions`, "bot-owner")).json() as { revisions: Array<{ state: string; limits: unknown }> };
    expect(listed.revisions.find((revision) => revision.state === "active")?.limits).toEqual({ recipients: 1, max_messages_per_run: 1, max_messages_per_day: 1 });
    expect(JSON.stringify(listed)).not.toContain("recipient_allowlist");
  });
});

describe("where a bot's change came from (D09.M7.2)", () => {
  it("keeps the chat with the revision, and ignores a malformed one", async () => {
    const h = harness();
    const bot = async (chat: string) => {
      const response = await spacesWorker.fetch(new Request("https://spaces.test/spaces/space-1/scheduled-jobs", { method: "POST", headers: {
        "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-user-id": "bot-owner",
        "x-naelao-internal-token": await mintInternalToken(secret, "tenant-1"), "x-naelao-schedule-author": "bot", "x-naelao-source-chat-id": chat,
      }, body: JSON.stringify({ name: "n", cron_expression: "0 9 * * *", goal: "g", project_id: "project-1" }) }), h.env as never, execCtx);
      return { status: response.status, chats: h.db.db.prepare("SELECT source_chat_id FROM scheduled_job_revisions").all() };
    };
    expect(await bot("chat-1")).toEqual({ status: 201, chats: [{ source_chat_id: "chat-1" }] });
    expect((await bot("../etc")).chats).toContainEqual({ source_chat_id: null });
  });
});
