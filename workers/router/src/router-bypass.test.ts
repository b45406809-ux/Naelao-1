// Regressions found by D21-05: login limits must apply to the path the downstream worker will see, and
// lifecycle routes must be matched without the /v1 mount prefix.
import { signJwt } from "@naelao/auth";
import { describe, expect, it } from "vitest";
import { app, type Env } from "./index";

function harness() {
  const limiterKeys: string[] = [];
  const reached: string[] = [];
  const worker = { fetch: async (request: Request) => { reached.push(new URL(request.url).pathname); return Response.json({}, { status: 401 }); } };
  const env = {
    ENVIRONMENT: "test", JWT_SECRET: "jwt-secret", PLATFORM_SECRET: "platform-secret",
    AUTH_WORKER: worker, SPACES_WORKER: worker,
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ status: "suspended" }) }) }) },
    RATE_LIMIT_DO: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (input: Request | string) => {
      const url = typeof input === "string" ? input : input.url;
      limiterKeys.push(`${name.split(":")[0]} ${new URL(url).pathname}`);
      return Response.json({ allowed: true, blocked: false, retry_after_ms: 0 });
    } }) },
  } as unknown as Env;
  return { env, limiterKeys, reached };
}
const login = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify(body) });

describe("login limits cannot be skipped", () => {
  for (const path of ["/v1/auth/%6Cogin", "/v1/spaces/s1/end-users/%6Cogin"]) {
    it(`percent-encoded ${path} is limited like /login`, async () => {
      const h = harness();
      await app.request(path, login({ email: "a@example.com", password: "p" }), h.env);
      expect(h.limiterKeys).toContain("preauth /check");
      expect(h.limiterKeys).toContain("account-login /login/failure");
    });
  }

  for (const path of ["/v1/auth/login", "/v1/spaces/s1/end-users/login"]) {
    it(`a padded body on ${path} is refused instead of skipping the account limit`, async () => {
      const h = harness();
      const response = await app.request(path, login({ email: "a@example.com", password: "p", pad: "x".repeat(20_000) }), h.env);
      expect(response.status).toBe(413);
      expect(h.reached).toEqual([]);
    });
  }
});

describe("suspended tenant", () => {
  it("can still read and cancel its erasure request", async () => {
    const h = harness();
    const token = await signJwt({ sub: "u1", tid: "t-erasing", email: "o@example.com", role: "owner", scopes: [] }, "jwt-secret");
    for (const method of ["GET", "DELETE"]) {
      const response = await app.request("/v1/builder/erasure/req-1", { method, headers: { authorization: `Bearer ${token}` } }, h.env);
      expect(await response.text()).not.toContain("tenant_suspended");
    }
    expect(h.reached).toEqual(["/builder/erasure/req-1", "/builder/erasure/req-1"]);
  });
});
