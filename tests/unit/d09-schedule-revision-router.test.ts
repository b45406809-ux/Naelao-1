import { signJwt } from "@naelao/auth";
import { describe, expect, it } from "vitest";
import routerWorker, { PRODUCT_END_USER_PATH_PATTERNS } from "../../workers/router/src/index.js";
import { activeTenantDb } from "./helpers/active-tenant-db.js";

// D09.8.6 router wiring: Project-scoped schedule routes are reachable by product end users through the
// allowlist (authorization stays on the spaces worker), and the billing plan/usage-alert/model-catalog
// reads reach the billing worker through the platform-JWT proxy.
const JWT_SECRET = "test-jwt-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function matchesEndUserPath(path: string): boolean {
  return PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

describe("router allowlist for Project-scoped schedules (D09.8.6)", () => {
  it.each([
    "/spaces/s1/projects/p1/schedules",
    "/spaces/s1/projects/p1/schedules/j1",
    "/spaces/s1/projects/p1/schedules/j1/revisions/r1/approve",
    "/spaces/s1/projects/p1/schedules/j1/revisions/r1/reject",
  ])("allows %s", (path) => {
    expect(matchesEndUserPath(path)).toBe(true);
  });

  it.each([
    "/spaces/s1/projects/p1/schedules/j1/revisions/r1/publish",
    "/spaces/s1/projects/p1/schedules/j1/extra/segments",
  ])("does not allow %s", (path) => {
    expect(matchesEndUserPath(path)).toBe(false);
  });
});

describe("router billing proxies for plan and usage reads", () => {
  it.each(["/v1/billing/plans", "/v1/billing/usage-alerts", "/v1/billing/model-catalog"])("proxies %s to the billing worker", async (path) => {
    const token = await signJwt({ sub: "user-1", tid: "tenant-1", email: "u@example.com", role: "owner", scopes: [] }, JWT_SECRET);
    const billing = { fetch: async (req: Request) => Response.json({ worker: "BILLING", path: new URL(req.url).pathname }) } as unknown as Fetcher;
    const env = {
      ENVIRONMENT: "test", JWT_SECRET, PLATFORM_SECRET: "test-platform-secret", PLATFORM_DB: activeTenantDb(),
      SPACES_WORKER: { fetch: async () => Response.json({}) }, KNOWLEDGE_WORKER: { fetch: async () => Response.json({}) },
      AGENTS_WORKER: { fetch: async () => Response.json({}) }, CREDENTIALS_WORKER: { fetch: async () => Response.json({}) },
      BILLING_WORKER: billing,
      RATE_LIMIT_DO: { idFromName: (name: string) => ({ name }), get: () => ({ fetch: async () => Response.json({ allowed: true, remaining: 4, retry_after_ms: 0 }) }) },
    };
    const res = await routerWorker.fetch(new Request(`https://router.naelao.com${path}`, { headers: { authorization: `Bearer ${token}` } }),
      env as never, execCtx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ worker: "BILLING" });
  });
});
