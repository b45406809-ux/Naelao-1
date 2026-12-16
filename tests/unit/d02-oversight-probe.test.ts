import { describe, it, expect } from "vitest";
import { SpaceDO } from "../../workers/spaces/src/do/SpaceDO.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "../../workers/spaces/src/index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "../../workers/spaces/src/sqlite-d1-test-helpers.js";

// D02.M3.1 oversight projection (accept A-D02-M3.1-1): a Space owner or admin manages a member's
// bot (settings, usage, status) but never reads the bot owner's private chat content through the
// thread routes. Only the bot owner and the bot's project members read its threads.

function makeSpaceDO(): SpaceDO {
  return new SpaceDO({ storage: createDOStorage() } as never, { PLATFORM_SECRET: "test-secret" } as never);
}

async function call(doInstance: SpaceDO, path: string, method: string, body?: unknown): Promise<{ status: number; json: any }> {
  const resp = await doInstance.fetch(new Request(`http://space-do${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));
  return { status: resp.status, json: await resp.json().catch(() => null) };
}

async function harness() {
  const spaceDO = makeSpaceDO();
  await call(spaceDO, "/members", "POST", { space_id: "space1", user_id: "owner-1", role: "owner" });
  await call(spaceDO, "/members", "POST", { space_id: "space1", user_id: "admin-1", role: "admin" });
  await call(spaceDO, "/members", "POST", { space_id: "space1", user_id: "bob", role: "member" });
  const project = await call(spaceDO, "/projects", "POST", { space_id: "space1", name: "Bob bot", created_by: "bob", visibility: "private" });
  const projectId = project.json.id as string;
  const thread = await call(spaceDO, "/threads", "POST", { space_id: "space1", project_id: projectId, title: "Bob private chat" });
  return { spaceDO, projectId, threadId: thread.json.id as string };
}

describe("D02.M3.1 oversight projection (A-D02-M3.1-1)", () => {
  it("an admin gets 404 for a member's private bot thread on the thread detail route", async () => {
    const { spaceDO, threadId } = await harness();
    expect((await call(spaceDO, `/threads/${threadId}?viewer_id=admin-1`, "GET")).status).toBe(404);
  });

  it("an owner gets 404 for a member's private bot thread on the thread detail route", async () => {
    const { spaceDO, threadId } = await harness();
    expect((await call(spaceDO, `/threads/${threadId}?viewer_id=owner-1`, "GET")).status).toBe(404);
  });

  it("an admin does not see a member's private bot thread in the thread list", async () => {
    const { spaceDO, projectId, threadId } = await harness();
    const list = await call(spaceDO, `/threads?space_id=space1&project_id=${projectId}&viewer_id=admin-1`, "GET");
    const ids = (list.json?.data ?? []).map((t: { id: string }) => t.id);
    expect(ids).not.toContain(threadId);
  });

  it("the bot owner still reads their own private bot thread", async () => {
    const { spaceDO, threadId } = await harness();
    expect((await call(spaceDO, `/threads/${threadId}?viewer_id=bob`, "GET")).status).toBe(200);
  });

  it("the admin still reads the bot's settings (per-bot projection stays visible)", async () => {
    const { spaceDO, projectId } = await harness();
    expect((await call(spaceDO, `/projects/${projectId}?space_id=space1&viewer_id=admin-1`, "GET")).status).toBe(200);
  });
});

// Route probe: every message-bearing Space worker route forwards the authenticated end user as
// viewer_id and never as the system space_manager flag, so the SpaceDO oversight rule applies.
describe("D02.M3.1 route probe: message-bearing Space routes apply the oversight rule", () => {
  const secret = "d02-oversight-probe-secret";
  const routes = [
    "/spaces/s1/threads",
    "/spaces/s1/threads/t1",
  ];

  for (const path of routes) {
    it(`GET ${path} forwards the admin as viewer_id, never as space_manager`, async () => {
      const { platform } = sqliteD1(PLATFORM_SCHEMA);
      platform.prepare("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')").run();
      platform.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES ('m-admin','s1','t1','admin-1','admin')").run();
      const forwarded: string[] = [];
      const stub = {
        fetch: async (request: Request) => {
          forwarded.push(new URL(request.url).search + " " + new URL(request.url).pathname);
          return Response.json({ data: [], count: 0 });
        },
      };
      const env = { PLATFORM_DB: platform, PLATFORM_SECRET: secret, SPACE_DO: { idFromName: (n: string) => n, get: () => stub } } as never;
      const response = await spacesWorker.fetch(new Request(`https://spaces.test${path}`, {
        headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": "admin-1", "x-naelao-role": "product_end_user",
          "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
      }), env);
      expect(response.status).toBe(200);
      expect(forwarded).toHaveLength(1);
      expect(forwarded[0]).toContain("viewer_id=admin-1");
      expect(forwarded[0]).not.toContain("space_manager=1");
    });
  }
});
