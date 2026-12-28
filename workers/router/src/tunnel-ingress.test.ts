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
