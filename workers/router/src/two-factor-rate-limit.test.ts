import { describe, expect, it, vi } from "vitest";
import type { Env } from "./env.js";
import worker from "./index.js";

// D01.W7: the six-digit second step is rate limited before it reaches the auth worker.
describe("2FA sign-in step at the Router", () => {
  it("answers 429 without calling the auth worker once the limit is spent", async () => {
    const authFetch = vi.fn(async () => Response.json({}));
    const keys: string[] = [];
    const env = { ENVIRONMENT: "test", JWT_SECRET: "synthetic-jwt", PLATFORM_SECRET: "synthetic-platform-secret",
      AUTH_WORKER: { fetch: authFetch },
      RATE_LIMIT_DO: { idFromName: (name: string) => name, get: (key: string) => ({ fetch: async () => {
        keys.push(key); return Response.json({ allowed: false, remaining: 0, retry_after_ms: 1000 });
      } }) } } as unknown as Env;
    const response = await worker.fetch(new Request("https://router.test/v1/auth/login/2fa", {
      method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.9" },
      body: JSON.stringify({ challenge: "c", code: "000000" }),
    }), env, {} as never);
    expect(response.status).toBe(429);
    expect(keys.some((key) => key.includes("builder-2fa"))).toBe(true);
    expect(authFetch).not.toHaveBeenCalled();
  });
});
