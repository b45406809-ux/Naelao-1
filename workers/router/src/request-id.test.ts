import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import { app, type Env } from "./index";

const secret = "request-id-router-test-secret";
const names = ["auth", "spaces", "knowledge", "eval", "agents", "credentials", "analytics", "billing", "marketplace", "portal-router", "sandboxes"];
const bindingKeys: Record<string, string> = { auth: "AUTH_WORKER", spaces: "SPACES_WORKER", knowledge: "KNOWLEDGE_WORKER", eval: "EVAL_WORKER", agents: "AGENTS_WORKER",
  credentials: "CREDENTIALS_WORKER", analytics: "ANALYTICS_WORKER", billing: "BILLING_WORKER", marketplace: "MARKETPLACE_WORKER", "portal-router": "PORTAL_ROUTER", sandboxes: "SANDBOXES_WORKER" };
const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", reseller_status: "active" }) }) }) } as unknown as D1Database;

function healthyEnv(overrides: Record<string, unknown> = {}) {
  const fetchers: Record<string, ReturnType<typeof vi.fn>> = {};
  const env: Record<string, unknown> = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB };
  for (const name of names) {
    fetchers[name] = vi.fn(async (_request: Request) => Response.json({ status: "ok", service: name, env: "test" }));
    env[bindingKeys[name]!] = { fetch: fetchers[name] };
  }
  Object.assign(env, overrides);
  return { env: env as unknown as Env, fetchers };
}

describe("router request id (NQA07)", () => {
  it("forwards a valid incoming id on service-binding calls and returns it", async () => {
    const { env, fetchers } = healthyEnv();
    const token = await signJwt({ sub: "u1", tid: "t1", email: "a@b.test", role: "owner", scopes: [] }, secret);
    const seen: Array<string | null> = [];
    (env as unknown as { SPACES_WORKER: { fetch: unknown } }).SPACES_WORKER = { fetch: vi.fn(async (r: Request) => { seen.push(r.headers.get("x-request-id")); return Response.json({ ok: true }); }) };
    const response = await app.request("/v1/spaces", { headers: { authorization: `Bearer ${token}`, "x-request-id": "client-req-1" } }, env);
    expect(response.headers.get("x-request-id")).toBe("client-req-1");
    expect(seen).toEqual(["client-req-1"]);
    expect(fetchers.spaces).not.toHaveBeenCalled();
  });

  it("generates an id when none or an invalid one is sent, and replaces it downstream", async () => {
    const { env } = healthyEnv();
    const token = await signJwt({ sub: "u1", tid: "t1", email: "a@b.test", role: "owner", scopes: [] }, secret);
    const seen: Array<string | null> = [];
    (env as unknown as { SPACES_WORKER: { fetch: unknown } }).SPACES_WORKER = { fetch: vi.fn(async (r: Request) => { seen.push(r.headers.get("x-request-id")); return Response.json({}); }) };
    const response = await app.request("/v1/spaces", { headers: { authorization: `Bearer ${token}`, "x-request-id": "bad id with spaces!" } }, env);
    const id = response.headers.get("x-request-id")!;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen).toEqual([id]);
  });

  it("returns the id in the header and JSON body of error responses", async () => {
    const { env } = healthyEnv();
    const unauthorized = await app.request("/v1/spaces", { headers: { "x-request-id": "err-req-1" } }, env);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("x-request-id")).toBe("err-req-1");
    expect(((await unauthorized.json()) as { request_id: string }).request_id).toBe("err-req-1");
    const missing = await app.request("/nope", {}, env);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { request_id: string }).request_id).toBe(missing.headers.get("x-request-id"));
  });
});

describe("operator dependency health detail (NQA07)", () => {
  const failing = () => healthyEnv({
    AUTH_WORKER: { fetch: vi.fn(async () => new Response(null, { status: 500 })) },
    SPACES_WORKER: { fetch: vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/builder/operator/whoami") {
        return request.headers.get("x-naelao-role") === "owner" && request.headers.get("x-naelao-tenant-id") === "team-tenant"
          ? Response.json({ operator: true }) : Response.json({ error_code: "forbidden" }, { status: 403 });
      }
      throw new Error("offline");
    }) },
  });

  it("keeps anonymous callers on the aggregate summary even with detail=1", async () => {
    const { env } = failing();
    const response = await app.request("/health/dependencies?detail=1", {}, env);
    expect(response.status).toBe(503);
    const text = JSON.stringify(await response.json());
    expect(text).toContain("\"failed\":2");
    expect(text).not.toContain("auth");
    expect(text).not.toContain("dependencies");
  });

  it("names failing dependencies for the authenticated team operator", async () => {
    const { env } = failing();
    const token = await signJwt({ sub: "op", tid: "team-tenant", email: "op@naelao.test", role: "owner", scopes: [] }, secret);
    const response = await app.request("/health/dependencies?detail=1", { headers: { authorization: `Bearer ${token}`, "x-request-id": "op-req" } }, env);
    expect(response.status).toBe(503);
    const body = (await response.json()) as { failed: number; request_id: string; dependencies: Array<{ service: string; ok: boolean; reason?: string }> };
    expect(body.request_id).toBe("op-req");
    expect(body.failed).toBe(2);
    expect(body.dependencies.filter(d => !d.ok).map(d => `${d.service}:${d.reason}`).sort()).toEqual(["auth:http_error", "spaces:unreachable"]);
  });

  it("refuses detail to an authenticated non-team principal", async () => {
    const { env } = failing();
    const token = await signJwt({ sub: "u", tid: "other-tenant", email: "u@x.test", role: "owner", scopes: [] }, secret);
    const response = await app.request("/health/dependencies?detail=1", { headers: { authorization: `Bearer ${token}` } }, env);
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("dependencies");
  });
});
