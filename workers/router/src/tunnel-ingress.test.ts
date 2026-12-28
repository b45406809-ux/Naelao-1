import { describe, expect, it, vi } from "vitest";
import { app, type Env } from "./index";

// D16: a connected computer has no sign-in of its own. Its one-use ticket and signed proofs are checked behind these
// routes, so the router has to let them through, without any identity a caller makes up.
describe("connected computer ingress", () => {
  it.each([
    ["POST", "/tunnel/enroll"],
    ["POST", "/tunnel/authenticate"],
    ["GET", "/tunnel/tenant-1/space-1/machine-1/connect?ticket=one-use"],
  ])("forwards %s %s to Agents with made-up identity headers removed", async (method, path) => {
    const fetch = vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe(path.split("?")[0]);
      expect(new URL(request.url).protocol).toBe("https:");
      expect([...request.headers.keys()].filter((name) => name.startsWith("x-naelao-"))).toEqual([]);
      return Response.json({ ok: true });
    });
    const response = await app.request(`https://api.example.test${path}`, { method, headers: { "x-naelao-tenant-id": "someone-else", upgrade: "websocket" },
      ...(method === "POST" ? { body: "{}" } : {}) }, { AGENTS_WORKER: { fetch } } as unknown as Env);
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("forwards nothing else under /tunnel", async () => {
    const fetch = vi.fn();
    const response = await app.request("https://api.example.test/tunnel/revoke", { method: "POST" }, { AGENTS_WORKER: { fetch } } as unknown as Env);
    expect(response.status).not.toBe(200);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("connected computer administration (D16.M11)", () => {
  it.each(["/v1/spaces/space-1/tunnels", "/v1/spaces/space-1/tunnels/enrollment", "/v1/spaces/space-1/tunnels/machine-1/revoke"])(
    "lets a signed-in product user reach %s on the Spaces worker", async (path) => {
      const secret = "router-test-platform-secret";
      const spaces = vi.fn(async (request: Request) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith("/sessions/verify") || url.pathname.includes("/internal/")) return Response.json({ valid: true, end_user_id: "user-1", tenant_id: "tenant-1" });
        return Response.json({ reached: url.pathname });
      });
      const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active", tenant_id: "tenant-1", id: "space-1" }), all: async () => ({ results: [] }) }) }) } as unknown as D1Database;
      const response = await app.request(path, { method: path.endsWith("tunnels") ? "GET" : "POST", headers: { authorization: "Bearer nps_test", "x-naelao-end-user-id": "user-1" } },
        { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB, SPACES_WORKER: { fetch: spaces } } as unknown as Env);
      expect(await response.text()).not.toContain("Malformed JWT");
    });
});
