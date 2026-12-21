import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "./index.js";

// D07.P15.d.1: the Spaces worker route that carries the agents worker's board writes and reads to the Space DO.
const secret = "board-worker-route-secret";

function harness() {
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  const stub = { fetch: vi.fn(async (request: Request) => {
    const url = new URL(request.url);
    calls.push({ method: request.method, path: url.pathname + url.search, body: request.method === "GET" || request.method === "DELETE" ? undefined : await request.text() });
    return Response.json({ revision: 1, changed: true });
  }) };
  const env = { PLATFORM_SECRET: secret, SPACE_DO: { idFromName: (name: string) => name, get: () => stub } } as never;
  const call = async (method: string, path: string, opts: { token?: string | null; tenant?: string | null; body?: unknown } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.tenant !== null) headers["x-naelao-tenant-id"] = opts.tenant ?? "t1";
    const token = opts.token === undefined ? await mintInternalToken(secret, "t1") : opts.token;
    if (token) headers["x-naelao-internal-token"] = token;
    return spacesWorker.fetch(new Request(`https://spaces.test${path}`, {
      method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) }), env);
  };
  return { call, calls, stub };
}

const PATH = "/spaces/s1/projects/p%201/session-activity";

describe("Spaces worker route /spaces/:spaceId/projects/:projectId/session-activity", () => {
  it("refuses a request with no internal token, a wrong token or a token for another tenant, and forwards nothing", async () => {
    const h = harness();
    expect((await h.call("PUT", PATH, { token: null, body: { session_id: "s1" } })).status).toBeGreaterThanOrEqual(401);
    expect((await h.call("GET", `${PATH}?viewer_id=bob`, { token: "not-a-token" })).status).toBeGreaterThanOrEqual(401);
    expect((await h.call("GET", `${PATH}?viewer_id=bob`, { token: await mintInternalToken("some-other-secret", "t1") })).status).toBeGreaterThanOrEqual(401);
    expect(h.stub.fetch).not.toHaveBeenCalled();
  });

  it("refuses a request that names no tenant, or a tenant the token was not minted for, and forwards nothing", async () => {
    const h = harness();
    expect((await h.call("PUT", PATH, { tenant: null, body: { session_id: "s1" } })).status).toBeGreaterThanOrEqual(401);
    expect((await h.call("PUT", PATH, { tenant: "t2", body: { session_id: "s1" } })).status).toBeGreaterThanOrEqual(401);
    expect(h.stub.fetch).not.toHaveBeenCalled();
  });

  it("forwards PUT, GET and DELETE to the Space DO with the project id encoded, the query kept and the body intact", async () => {
    const h = harness();
    const row = { session_id: "s1", kind: "chat", visibility: "private", owner_id: "bob", state: "running" };
    expect((await h.call("PUT", PATH, { body: row })).status).toBe(200);
    expect((await h.call("GET", `${PATH}?viewer_id=bob`)).status).toBe(200);
    expect((await h.call("DELETE", `${PATH}?session_id=s1`)).status).toBe(200);
    expect(h.calls).toEqual([
      { method: "PUT", path: "/projects/p%201/session-activity", body: JSON.stringify(row) },
      { method: "GET", path: "/projects/p%201/session-activity?viewer_id=bob", body: undefined },
      { method: "DELETE", path: "/projects/p%201/session-activity?session_id=s1", body: undefined },
    ]);
  });

  it("returns the Space DO's status and JSON unchanged", async () => {
    const h = harness();
    h.stub.fetch.mockResolvedValueOnce(Response.json({ error_code: "invalid_session_activity" }, { status: 400 }));
    const response = await h.call("PUT", PATH, { body: { session_id: "s1", kind: "nope" } });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error_code: "invalid_session_activity" });
  });
});
