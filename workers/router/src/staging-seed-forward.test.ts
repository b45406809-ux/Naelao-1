import { describe, expect, it, vi } from "vitest";
import app from "./index.js";

function env(environment: string) {
  const forwarded: string[] = [];
  return {
    forwarded,
    bindings: {
      ENVIRONMENT: environment,
      JWT_SECRET: "jwt-secret", PLATFORM_SECRET: "platform-secret",
      AUTH_WORKER: { fetch: vi.fn(async (request: Request) => { forwarded.push(new URL(request.url).pathname); return Response.json({ ok: true }); }) },
      RATE_LIMIT_DO: { idFromName: () => "id", get: () => ({ fetch: async () => Response.json({ allowed: true, retry_after_ms: 0 }) }) },
    },
  };
}
const post = (bindings: unknown, path: string) => app.fetch(new Request(`http://router${path}`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }),
  bindings as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never);

describe("D01.W10 staging seed forward", () => {
  it("forwards seed and cleanup on staging only", async () => {
    const staging = env("staging");
    expect((await post(staging.bindings, "/v1/__staging/seed")).status).toBe(200);
    await post(staging.bindings, "/v1/__staging/cleanup");
    expect(staging.forwarded).toEqual(["/internal/staging/seed", "/internal/staging/cleanup"]);
    const production = env("production");
    expect((await post(production.bindings, "/v1/__staging/seed")).status).toBe(404);
    expect(production.forwarded).toEqual([]);
  });
});
