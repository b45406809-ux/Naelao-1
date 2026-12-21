import { describe, expect, it } from "vitest";
import { app, type Env } from "../../workers/router/src/index";

// D21-05 (spec D21.M1.1, M1.4, M1.5, M1.7, D21.4): router edge behaviour through the real Hono app.
// Dependencies are absent on purpose: every request here must be decided at the edge, before any proxy.

const ALLOWLIST = "https://app.naelao.com,https://dash.naelao.com";
const baseEnv = (extra: Record<string, unknown> = {}) => ({
  ENVIRONMENT: "test",
  JWT_SECRET: "test-secret",
  PLATFORM_SECRET: "test-secret",
  PLATFORM_APEX: "naelao.com",
  CORS_ALLOWLIST: ALLOWLIST,
  // A limiter that always allows, so these tests observe the edge decision and not the limiter.
  RATE_LIMIT_DO: { idFromName: () => ({}), get: () => ({ fetch: async () => Response.json({ allowed: true, retry_after_ms: 0 }) }) },
  ...extra,
}) as unknown as Env;
const send = (path: string, init: RequestInit = {}, extra: Record<string, unknown> = {}) =>
  app.request(path, init, baseEnv(extra));

describe("D21-05 router edge: request ids", () => {
  it("returns a request id on every response, including unknown routes", async () => {
    for (const path of ["/health", "/no-such-route"]) {
      const response = await send(path);
      expect(response.headers.get("x-request-id"), path).toBeTruthy();
    }
  });

  it("replaces a client request id that is not 1-64 characters of [A-Za-z0-9-]", async () => {
    // "x" + U+00EF: a legal header byte string (≤ 255) that is still outside [A-Za-z0-9-]. An RTL
    // override cannot be sent as a header value at all (fetch rejects it), so it is not a fixture.
    const bad = ["a".repeat(65), "bad id!", "xï"];
    for (const value of bad) {
      const response = await send("/health", { headers: { "x-request-id": value } });
      expect(response.headers.get("x-request-id")).not.toBe(value);
    }
  });
});

describe("D21-05 router edge: CORS", () => {
  it("does not echo a look-alike origin", async () => {
    const response = await send("/health", { headers: { origin: "https://naelao.com.evil.com" } });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("does not echo a null origin", async () => {
    const response = await send("/health", { headers: { origin: "null" } });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("echoes only an exact allowlisted origin and marks the response Vary: Origin", async () => {
    const response = await send("/health", { headers: { origin: "https://app.naelao.com" } });
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.naelao.com");
    expect(response.headers.get("vary") ?? "").toContain("Origin");
  });

  it("never answers with a wildcard origin", async () => {
    const response = await send("/health", { headers: { origin: "https://attacker.example" } });
    expect(response.headers.get("access-control-allow-origin")).not.toBe("*");
  });
});

describe("D21-05 router edge: claims", () => {
  // /v1/evals is mounted on the protected `api` sub-app, so the platform JWT check runs at the edge.
  const protectedPath = "/v1/evals";
  // A structurally valid JWT whose signature was not produced with JWT_SECRET.
  const forged = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiJ1c2VyLTEiLCJ0aWQiOiJ0ZW5hbnQtMSIsInJvbGUiOiJvd25lciJ9", "c2lnbmF0dXJlLW5vdC1mcm9tLXRoZS1wbGF0Zm9ybQ"].join(".");

  it("rejects an anonymous request to a protected route with 401", async () => {
    const response = await send(protectedPath);
    expect(response.status).toBe(401);
  });

  it("rejects a malformed bearer token with 401", async () => {
    const response = await send(protectedPath, { headers: { authorization: "Bearer not.a.jwt" } });
    expect(response.status).toBe(401);
  });

  it("rejects a JWT with a forged signature with 401", async () => {
    const response = await send(protectedPath, { headers: { authorization: `Bearer ${forged}` } });
    expect(response.status).toBe(401);
  });

  it("never answers a protected route with 200 without credentials", async () => {
    const response = await send(protectedPath, { headers: { authorization: "" } });
    expect(response.status).not.toBe(200);
  });
});

describe("D21-05 router edge: path handling", () => {
  // Tricky paths on the protected api mount must never reach a handler without credentials and never 200 or 500.
  const paths = [
    "/v1/evals/../evals",
    "/v1//evals",
    "/v1/evals/",
    "/v1/evals.",
    "/V1/evals",
    "/v1/evals%2Fx",
    "/v1/evals/%2e%2e/evals",
  ];

  for (const path of paths) {
    it(`does not serve ${path} without credentials`, async () => {
      const response = await send(path);
      expect([401, 404]).toContain(response.status);
    });
  }

  it("rejects a right-to-left override character in the path before routing (400)", async () => {
    const response = await send("/v1/evals/%E2%80%AE");
    expect(response.status).toBe(400);
  });
});
