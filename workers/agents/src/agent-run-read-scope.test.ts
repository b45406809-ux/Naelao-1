// A run or task is readable only through its own conversation, by someone allowed to read it.
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { TaskDO } from "./do/TaskDO.js";
import { app } from "./index.js";

const secret = "run-read-scope-secret";
const spaceId = "space-a", tenantId = "tenant-a";

/** task-1 belongs to user-a's chat "theirs"; user-b is a plain member of the Space who owns chat "mine". */
async function harness(spaceRole = "member") {
  const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
  const taskDo = new TaskDO({ storage, waitUntil: () => {} } as never);
  const call = (path: string, method: string, body: unknown) => taskDo.fetch(new Request(`http://task${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  await call("/tasks", "POST", { id: "task-1", space_id: spaceId, session_id: "theirs", tenant_id: tenantId, goal: "secret goal" });
  await call("/tasks/task-1/status", "PUT", { status: "processing" });
  await call("/tasks/task-1/status", "PUT", { status: "complete", result: JSON.stringify({ final_answer: "secret answer" }) });
  let traceReads = 0;
  const env = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
      first: async () => sql.includes("space_members") ? { role: spaceRole } : sql.includes("FROM spaces") ? { id: spaceId } : null,
      all: async () => ({ results: [] }),
    }) }) },
    SPACES_WORKER: { fetch: async (request: Request) => {
      const owns = new URL(request.url).pathname.includes("/sessions/mine") && request.headers.get("x-naelao-user-id") === "user-b";
      if (request.url.endsWith("/compact-scope")) return Response.json({ project_id: null, owned_by_caller: owns });
      return owns ? Response.json({ data: [] }) : new Response(null, { status: 404 });
    } },
    TASK_DO: { idFromName: (name: string) => name, get: () => ({ fetch: (input: string | Request, init?: RequestInit) => taskDo.fetch(typeof input === "string" ? new Request(input, init) : input) }) },
    // The session's DOs have no trace; only the Space assistant's DO (asked third) has one.
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (input: string | Request) => {
      const url = typeof input === "string" ? input : input.url;
      if (!url.includes("/trace")) return Response.json({ error: "not found" }, { status: 404 });
      traceReads += 1;
      return Response.json({ trace: traceReads > 2 ? [{ name: "secret step" }] : [] });
    } }) },
  } as never;
  const get = async (path: string, role = "product_end_user", user = "user-b") => {
    const response = await app.request(`/spaces/${spaceId}${path}`, { headers: { "x-naelao-tenant-id": tenantId, "x-naelao-user-id": user, "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken(secret, tenantId) } }, env);
    return { status: response.status, text: await response.text() };
  };
  return { get };
}

describe("reading another conversation's run", () => {
  it.each(["product_end_user", "owner"])("is not found through a different chat's run route (%s)", async (role) => {
    const { get } = await harness();
    const result = await get("/sessions/mine/agent/runs/task-1", role);
    expect(result.status).toBe(404);
    expect(result.text).not.toContain("secret answer");
  });

  it("is refused through its own chat to someone who does not own it", async () => {
    const { get } = await harness();
    expect((await get("/sessions/theirs/agent/runs/task-1")).status).toBe(404);
  });

  it("is refused to a plain Space member by task id and by task list", async () => {
    const { get } = await harness();
    for (const path of ["/tasks/task-1", "/tasks?session_id=theirs"]) {
      const result = await get(path);
      expect([403, 404]).toContain(result.status);
      expect(result.text).not.toContain("secret");
    }
  });

  it("does not hand a plain member the Space assistant's trace through their own chat", async () => {
    const { get } = await harness();
    expect((await get("/sessions/mine/agent/runs/wake-1/trace")).text).not.toContain("secret step");
  });

  it("does not show a Space admin the record of a member's private chat", async () => {
    const { get } = await harness("admin");
    for (const path of ["/sessions/theirs/agent/runs/task-1/trace", "/sessions/theirs/agent/runs/task-1/timeline", "/sessions/theirs/agent/runs/task-1"]) {
      const result = await get(path);
      expect([path, result.status]).toEqual([path, 404]);
      expect(result.text).not.toContain("secret");
    }
  });
});
