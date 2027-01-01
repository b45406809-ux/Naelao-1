import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { rollbackSpace, type Env } from "../../workers/provisioner/src/index.js";
import { retryCleanupOutbox } from "../../workers/provisioner/src/cleanup-outbox.js";
import { claimProvisionLease } from "../../workers/provisioner/src/provisioning-lease.js";
import { createFakeD1, type FakeD1 } from "../stubs/d1-sqlite.js";

// D21-06 (spec D21.M2.2): a rollback step that fails is recorded durably and retried by the cron handler.

const directory = join(__dirname, "../../infra/migrations");
const migrations = readdirSync(directory).filter((name) => /^\d+.*\.sql$/.test(name)).sort()
  .map((name) => readFileSync(join(directory, name), "utf8"));

const ALL_STEPS = ["db_status", "r2_prefixes", "external_portal", "owner_member", "agents"];

type Failure = "r2" | "portal" | "scheduled_jobs" | "agent_list" | "agent_delete" | "member" | "status" | "space_cache";

function harness() {
  const db: FakeD1 = createFakeD1(migrations);
  db.db.exec("PRAGMA foreign_keys = OFF");
  db.db.prepare("INSERT INTO spaces (id, tenant_id, spacetype_id, name, status) VALUES ('space-1','tenant-1','launchpad','S','provisioning')").run();
  const failing = new Set<Failure>();
  const r2 = new Set(["spaces/space-1/kb/.keep"]);
  const portal = new Set(["portal-space:space-1"]);
  const cache = new Set(["space:tenant-1:space-1"]);
  const agents = new Set(["space-1:naelao"]);
  const members = new Set(["user-1"]);
  const broken = (kind: Failure) => { if (failing.has(kind)) throw new Error(`injected ${kind}`); };

  const platformDb = {
    prepare(sql: string) {
      if (sql.startsWith("DELETE FROM scheduled_jobs")) broken("scheduled_jobs");
      if (sql.startsWith("UPDATE spaces SET status = 'error'")) broken("status");
      return db.prepare(sql);
    },
  };
  const env = {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: "secret",
    PLATFORM_DB: platformDb,
    SPACES_KV: { delete: async (key: string) => { broken("space_cache"); cache.delete(key); } },
    PORTAL_KV: { get: async () => null, delete: async (key: string) => { broken("portal"); portal.delete(key); } },
    SCRIPTS_R2: {
      list: async () => { broken("r2"); return { objects: [...r2].map((key) => ({ key })), truncated: false }; },
      delete: async (keys: string[]) => { keys.forEach((key) => r2.delete(key)); },
    },
    SPACES_WORKER: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        const id = decodeURIComponent(path.split("/").pop()!);
        const refused = new Response("refused", { status: 503 });
        if (request.method === "GET") {
          return failing.has("agent_list") ? refused : Response.json({ data: [...agents].map((agentId) => ({ id: agentId })) });
        }
        if (path.includes("/agent-definitions/")) {
          if (failing.has("agent_delete")) return refused;
          agents.delete(id);
          return Response.json({ deleted: true });
        }
        if (failing.has("member")) return refused;
        members.delete(id);
        return Response.json({ deleted: true });
      },
    },
  } as unknown as Env;
  const rows = () => db.db.prepare("SELECT step, target, attempts FROM provisioner_cleanup_outbox ORDER BY step, target").all() as Array<{ step: string; target: string; attempts: number }>;
  const rollback = () => rollbackSpace("space-1", "tenant-1", "launchpad", ALL_STEPS, env, "user-1");
  const clean = () => r2.size === 0 && portal.size === 0 && cache.size === 0 && agents.size === 0 && members.size === 0;
  const status = () => (db.db.prepare("SELECT status FROM spaces WHERE id='space-1'").get() as { status: string }).status;
  return { db, env, failing, rows, rollback, clean, status, r2, agents };
}

/** A time past every backoff: `day` days from now. */
const later = (day = 1) => Date.now() + day * 24 * 3600_000;

const CASES: Array<[Failure, string, string]> = [
  ["r2", "r2_prefixes", ""],
  ["portal", "portal", ""],
  ["scheduled_jobs", "scheduled_jobs", ""],
  ["agent_list", "agent_definitions", ""],
  ["agent_delete", "agent_definition", "space-1:naelao"],
  ["member", "owner_member", "user-1"],
  ["status", "status", ""],
  ["space_cache", "space_cache", ""],
];

describe("D21-06 rollback cleanup outbox", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("writes no row when every cleanup step succeeds", async () => {
    const h = harness();
    await h.rollback();
    expect(h.rows()).toEqual([]);
    expect(h.clean()).toBe(true);
    expect(h.status()).toBe("error");
  });

  it.each(CASES)("records a failed %s step once and redelivers it", async (failure, step, target) => {
    const h = harness();
    h.failing.add(failure);
    await h.rollback();
    await h.rollback();
    expect(h.rows()).toEqual([{ step, target, attempts: 0 }]);

    await retryCleanupOutbox(h.env, later());
    expect(h.rows()).toEqual([{ step, target, attempts: 1 }]);

    h.failing.clear();
    await retryCleanupOutbox(h.env, later(2));
    await retryCleanupOutbox(h.env, later(3));
    expect(h.rows()).toEqual([]);
    expect(h.clean()).toBe(true);
    expect(h.status()).toBe("error");
  });

  it("backs off: a row that just failed is not retried until it is due", async () => {
    const h = harness();
    h.failing.add("r2");
    await h.rollback();
    const now = Date.now() + 1_000;
    await retryCleanupOutbox(h.env, now);
    await retryCleanupOutbox(h.env, now + 1_000);
    expect(h.rows()[0]?.attempts).toBe(1);
  });

  it("drops the row without touching anything once a later attempt made the space active", async () => {
    const h = harness();
    h.failing.add("r2");
    await h.rollback();
    h.failing.clear();
    h.db.db.prepare("UPDATE spaces SET status='active' WHERE id='space-1'").run();
    await retryCleanupOutbox(h.env, later());
    expect(h.rows()).toEqual([]);
    expect(h.r2.size).toBe(1);
  });

  it("waits while a provisioning attempt holds the space lease", async () => {
    const h = harness();
    h.failing.add("r2");
    await h.rollback();
    h.failing.clear();
    await claimProvisionLease(h.db as never, "space-1", "tenant-1", "live-attempt");
    await retryCleanupOutbox(h.env, Date.now() + 1_000);
    expect(h.rows()).toHaveLength(1);
    expect(h.r2.size).toBe(1);
  });

  it("is run by the worker's scheduled handler", async () => {
    const h = harness();
    h.failing.add("member");
    await h.rollback();
    h.failing.clear();
    vi.spyOn(Date, "now").mockReturnValue(later());
    await worker.scheduled!({} as ScheduledController, h.env, {} as ExecutionContext);
    expect(h.rows()).toEqual([]);
  });
});
