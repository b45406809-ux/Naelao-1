// Spec P32.11: found on staging 2027-01-01, the live view fell through to the sessions catch-all and answered 404.
import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import { app, type Env } from "./index";

describe("Deep Solve routing", () => {
  it("sends the view and Stop all to the agents worker, not to Spaces", async () => {
    const secret = "deep-solve-router-test-secret";
    const seen: string[] = [];
    const AGENTS_WORKER = { fetch: vi.fn(async (request: Request) => { seen.push(`${request.method} ${new URL(request.url).pathname}`); return Response.json({ tree: null }); }) };
    const token = await signJwt({ sub: "owner-1", tid: "tenant-1", email: "owner@example.test", role: "owner", scopes: [] }, secret);
    const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;
    const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB, SPACES_WORKER: { fetch: vi.fn() }, AGENTS_WORKER } as unknown as Env;
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.request("/v1/spaces/s1/sessions/c1/deep-solve", { headers }, env)).status).toBe(200);
    expect((await app.request("/v1/spaces/s1/sessions/c1/deep-solve/stop", { method: "POST", headers }, env)).status).toBe(200);
    expect(seen).toEqual(["GET /spaces/s1/sessions/c1/deep-solve", "POST /spaces/s1/sessions/c1/deep-solve/stop"]);
  });
});
