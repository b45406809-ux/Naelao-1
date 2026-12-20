import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";

const secret = "browser-live-route-secret";
const spaceId = "space-a", tenantId = "tenant-a", userId = "user-a";
const base = `/spaces/${spaceId}/sessions/thread-1/agent/browser-live`;

function env(calls: Array<{ path: string; body: unknown; tenant: string | null }>) {
  return {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ first: async () => sql.includes("FROM spaces") ? { id: spaceId } : null }) }) },
    BROWSER_WORKER: { fetch: async (request: Request) => {
      calls.push({ path: new URL(request.url).pathname, body: await request.json(), tenant: request.headers.get("x-naelao-tenant-id") });
      return Response.json({ sessions: [{ id: "s1", engine: "kitesurf" }], configured: true });
    } },
  } as never;
}

async function request(path: string, environment: never, init: { method?: string; body?: unknown; user?: string } = {}) {
  return app.request(path, { method: init.method ?? "GET", ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, ...(init.user === "" ? {} : { "x-naelao-user-id": init.user ?? userId }),
      "x-naelao-internal-token": await mintInternalToken(secret, tenantId) } }, environment);
}

describe("live browser view routes (D08b.M3.i)", () => {
  it("lists the signed-in person's sessions in this Space", async () => {
    const calls: Array<{ path: string; body: unknown; tenant: string | null }> = [];
    const response = await request(base, env(calls));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ sessions: [{ id: "s1" }] });
    expect(calls).toEqual([{ path: "/v1/live/sessions", body: { space_id: spaceId, actor_id: userId }, tenant: tenantId }]);
  });

  it("passes watch, control and hand back for the person, and nothing else", async () => {
    const calls: Array<{ path: string; body: unknown; tenant: string | null }> = [];
    for (const action of ["watch", "control", "handback"]) {
      expect((await request(base, env(calls), { method: "POST", body: { id: "s1", action } })).status).toBe(200);
    }
    expect(calls.map(call => call.body)).toEqual(["watch", "control", "handback"].map(action => ({ space_id: spaceId, actor_id: userId, id: "s1", action })));
    expect((await request(base, env(calls), { method: "POST", body: { id: "s1", action: "navigate" } })).status).toBe(400);
  });

  it("refuses a request with no signed-in person", async () => {
    const calls: Array<{ path: string; body: unknown; tenant: string | null }> = [];
    expect((await request(base, env(calls), { user: "" })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});
