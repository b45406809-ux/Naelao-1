import { errorResponse, mintInternalToken, signInternalRequest } from "@naelao/http";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registerImportRoutes } from "./imports.js";

const SECRET = "import-route-secret";
async function setup() {
  const seen: Array<{ method: string; path: string; user: string | null; body: any }> = [];
  const app = new Hono();
  app.onError((error) => errorResponse(error, "test"));
  registerImportRoutes(app as never, async () => ({ fetch: async (request: Request) => {
    const url = new URL(request.url);
    seen.push({ method: request.method, path: url.pathname, user: request.headers.get("x-naelao-user-id"), body: request.body ? await request.json() : null });
    return Response.json({ ok: true });
  } }) as never);
  const call = async (method: string, path: string, body?: string, user = "alex", signed = true) => {
    const headers = { "x-naelao-tenant-id": "t1", "x-naelao-user-id": user, "x-naelao-role": "owner", "content-type": "application/json",
      "x-naelao-internal-token": await mintInternalToken(SECRET, "t1") };
    const request = new Request(`http://spaces${path}`, { method, headers, ...(body ? { body } : {}) });
    return app.fetch(signed ? await signInternalRequest(request, SECRET) : new Request(`http://spaces${path}`, { method, ...(body ? { body } : {}) }), { PLATFORM_SECRET: SECRET, PLATFORM_DB: {} });
  };
  return { seen, call };
}

describe("import routes", () => {
  it("makes sure the Space bot exists, then sends the caller's own identity", async () => {
    const { seen, call } = await setup();
    expect((await call("POST", "/spaces/s1/imports/chats", JSON.stringify({ conversations: [], tenant_id: "evil", space_id: "evil", end_user_id: "sam" }))).status).toBe(200);
    expect(seen.map((s) => s.path)).toEqual(["/projects/space-bot", "/imports/chats"]);
    expect(seen[1]).toMatchObject({ user: "alex", body: { space_id: "s1", tenant_id: "t1", end_user_id: null, conversations: [] } });
  });
  it("forwards review calls", async () => {
    const { seen, call } = await setup();
    await call("GET", "/spaces/s1/imports/memories");
    await call("POST", "/spaces/s1/imports/memories/abc/approve");
    await call("POST", "/spaces/s1/imports/memories", JSON.stringify({ source: "claude", items: [] }));
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /imports/memories", "POST /imports/memories/abc/approve", "POST /imports/memories"]);
  });
  it("refuses unsigned, anonymous, oversized and unreadable requests", async () => {
    const { seen, call } = await setup();
    expect((await call("GET", "/spaces/s1/imports/memories", undefined, "alex", false)).status).toBe(403);
    expect((await call("GET", "/spaces/s1/imports/memories", undefined, "")).status).toBeGreaterThanOrEqual(401);
    expect((await call("POST", "/spaces/s1/imports/chats", JSON.stringify({ conversations: "x".repeat(1_100_000) }))).status).toBe(413);
    expect((await call("POST", "/spaces/s1/imports/chats", "{")).status).toBe(400);
    expect(seen).toEqual([]);
  });
});
