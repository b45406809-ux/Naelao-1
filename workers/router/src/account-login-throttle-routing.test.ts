import { describe, expect, it, vi } from "vitest";
import type { Env } from "./env.js";
import worker from "./index.js";

function fixture() {
  const attempts = new Map<string, number>();
  const authFetch = vi.fn(async () => new Response(JSON.stringify({ error_code: "unauthorized", message: "Invalid email or password" }), { status: 401 }));
  const spacesFetch = vi.fn(async () => new Response(JSON.stringify({ error_code: "bad_request", message: "Incorrect email or password" }), { status: 401 }));
  const rateLimit = {
    idFromName: (name: string) => name,
    get: (key: string) => ({ fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === "/check") return Response.json({ allowed: true, remaining: 100, retry_after_ms: 0 });
      if (path === "/login/status") return Response.json({ blocked: (attempts.get(key) ?? 0) >= 20 });
      if (path === "/login/failure") { attempts.set(key, (attempts.get(key) ?? 0) + 1); return Response.json({ failures: attempts.get(key), blocked: attempts.get(key)! >= 20 }); }
      if (path === "/login/success") { attempts.delete(key); return new Response(null, { status: 204 }); }
      return new Response(null, { status: 404 });
    } }),
  };
  const env = { ENVIRONMENT: "test", JWT_SECRET: "synthetic-jwt", PLATFORM_SECRET: "synthetic-platform-secret",
    AUTH_WORKER: { fetch: authFetch }, SPACES_WORKER: { fetch: spacesFetch }, RATE_LIMIT_DO: rateLimit } as unknown as Env;
  const login = async (path: string, ip: number) => worker.fetch(new Request(`https://router.test${path}`, {
    method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": `198.51.100.${ip}` },
    body: JSON.stringify({ email: " Person@Example.Invalid ", password: "wrong synthetic password" }),
  }), env, {} as never);
  return { login, authFetch, spacesFetch, attempts };
}

describe("per-account login throttling at Router", () => {
  it.each([
    ["/v1/auth/login", "builder"],
    ["/v1/spaces/space-a/end-users/login", "product"],
  ])("counts failed %s attempts across distinct IPs for the %s population", async (path) => {
    const h = fixture();
    const first = await h.login(path, 1);
    expect(first.status).toBe(401);
    const ordinaryBody = await first.clone().json();
    for (let attempt = 2; attempt <= 20; attempt++) expect((await h.login(path, attempt)).status, `attempt ${attempt}`).toBe(401);
    const calls = path.startsWith("/v1/auth/") ? h.authFetch : h.spacesFetch;
    expect(calls).toHaveBeenCalledTimes(20);
    const blocked = await h.login(path, 21);
    expect(blocked.status).toBe(401);
    expect(await blocked.json()).toEqual(ordinaryBody);
    expect(calls).toHaveBeenCalledTimes(20);
    expect(h.attempts.size).toBe(1);
  });
});
