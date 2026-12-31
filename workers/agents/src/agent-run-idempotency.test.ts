// 11.G14: a resent run start (same client_message_id) must not start a second run.
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { TaskDO } from "./do/TaskDO.js";
import { app } from "./index.js";

const secret = "run-idempotency-secret";
const spaceId = "space-a", tenantId = "tenant-a";

function harness(options: { durable?: boolean; failStart?: number } = {}) {
  const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
  const taskDo = new TaskDO({ storage, waitUntil: () => {} } as never);
  const started: string[] = [];
  const scriptRuns: string[] = [];
  let failStart = options.failStart ?? 0;
  const env = {
    PLATFORM_SECRET: secret, OPENROUTER_API_KEY: "test-key",
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("SELECT * FROM spaces") ? { id: spaceId, tenant_id: tenantId, name: "A", status: "active", config_json: "{}" }
        : sql.includes("FROM spaces s") ? { id: spaceId } : null,
      all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 0 } }),
    }) }) },
    SPACES_WORKER: { fetch: async (request: Request) => new URL(request.url).pathname.endsWith("/compact-scope")
      ? Response.json({ project_id: null, private_scratchpad: false }) : Response.json({ data: [] }) },
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
      const request = typeof input === "string" ? new Request(input, init) : input;
      if (new URL(request.url).pathname === "/script/run") {
        const body = await request.json<{ runId: string }>();
        scriptRuns.push(body.runId);
        return Response.json({ status: "completed", final_answer: "ok" });
      }
      return Response.json({});
    } }) },
    ...(options.durable === false ? {} : {
      TASK_DO: { idFromName: (name: string) => name, get: () => ({ fetch: (input: string | Request, init?: RequestInit) => taskDo.fetch(typeof input === "string" ? new Request(input, init) : input) }) },
      AGENT_TASK_WORKFLOW: {
        create: async ({ id }: { id: string }) => {
          if (failStart > 0) { failStart -= 1; throw new Error("workflow service unavailable"); }
          if (started.includes(id)) throw new Error("instance.already_exists");
          started.push(id);
        },
        get: async (id: string) => { if (!started.includes(id)) throw new Error("instance.not_found"); return { id }; },
      },
    }),
  } as never;
  const tasks = () => storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'tasks'").toArray().length
    ? Number((storage.sql.exec("SELECT COUNT(*) AS n FROM tasks").toArray()[0] as { n: number }).n) : 0;
  return { env, started, scriptRuns, tasks };
}

async function run(env: never, body: Record<string, unknown>, who: { user?: string; session?: string } = {}) {
  const response = await app.request(`/spaces/${spaceId}/sessions/${who.session ?? "session-a"}/agent/run`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": who.user ?? "owner-a", "x-naelao-role": "owner",
      "x-naelao-internal-token": await mintInternalToken(secret, tenantId) },
    body: JSON.stringify({ goal: "Run a normal task", ...body }),
  }, env, { waitUntil() {}, passThroughException() {} } as never);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("POST /agent/run idempotency", () => {
  it("answers a resend with the first run and creates nothing", async () => {
    const h = harness();
    const first = await run(h.env, { client_message_id: "m-1" });
    const again = await run(h.env, { client_message_id: "m-1" });
    expect(first.status).toBe(202);
    expect(again).toEqual(first);
    expect(h.started).toHaveLength(1);
    expect(h.tasks()).toBe(1);
  });

  it("gives concurrent resends one run", async () => {
    const h = harness();
    const [a, b] = await Promise.all([run(h.env, { client_message_id: "m-1" }), run(h.env, { client_message_id: "m-1" })]);
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(a.body.run_id).toBe(b.body.run_id);
    expect(h.started).toHaveLength(1);
    expect(h.tasks()).toBe(1);
  });

  it("starts the run on a resend when the first attempt never started it", async () => {
    const h = harness({ failStart: 1 });
    expect((await run(h.env, { client_message_id: "m-1" })).status).toBeGreaterThanOrEqual(500);
    expect((await run(h.env, { client_message_id: "m-1" })).status).toBe(202);
    expect(h.started).toHaveLength(1);
    expect(h.tasks()).toBe(1);
  });

  it("keeps runs apart by key, session and person, and without a key", async () => {
    const h = harness();
    const ids = [
      await run(h.env, { client_message_id: "m-1" }),
      await run(h.env, { client_message_id: "m-2" }),
      await run(h.env, { client_message_id: "m-1" }, { session: "session-b" }),
      await run(h.env, { client_message_id: "m-1" }, { user: "owner-b" }),
      await run(h.env, {}),
      await run(h.env, {}),
    ].map(r => r.body.run_id);
    expect(new Set(ids).size).toBe(6);
  });

  it("refuses a key that is empty, too long or not text", async () => {
    const h = harness();
    for (const client_message_id of ["", "x".repeat(257), 7]) expect((await run(h.env, { client_message_id })).status).toBe(400);
    expect(h.tasks()).toBe(0);
  });

  it("uses the same run id for a resend on the direct path, where the Agent DO replays it", async () => {
    const h = harness({ durable: false });
    await run(h.env, { client_message_id: "m-1" });
    await run(h.env, { client_message_id: "m-1" });
    expect(h.scriptRuns).toHaveLength(2);
    expect(h.scriptRuns[0]).toBe(h.scriptRuns[1]);
  });
});
