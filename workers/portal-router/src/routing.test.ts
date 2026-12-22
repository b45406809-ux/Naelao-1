import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index";

// Spec D15.M7.1 (host to Space resolution) and D15.M7.2 (proxy contract).

function platformDb() {
  return createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY, status TEXT NOT NULL)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)",
    "CREATE TABLE portal_domains(kind TEXT NOT NULL, hostname TEXT NOT NULL, tenant_id TEXT NOT NULL, space_id TEXT NOT NULL, PRIMARY KEY(kind, hostname))",
    "INSERT INTO orgs VALUES('tenant-1','active')",
    "INSERT INTO spaces VALUES('space-1','tenant-1','active')",
    "INSERT INTO spaces VALUES('space-archived','tenant-1','archived')",
    "INSERT INTO portal_domains VALUES('subdomain','acme','tenant-1','space-1')",
    "INSERT INTO portal_domains VALUES('subdomain','closed','tenant-1','space-archived')",
    "INSERT INTO portal_domains VALUES('domain','shop.example.com','tenant-1','space-1')",
  ]);
}

function env() {
  return {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: "portal-router-test-secret",
    PORTAL_ORIGIN: "https://portal.naelao.app",
    PORTAL_APEX: "naelao.app",
    PLATFORM_DB: platformDb(),
  } as never;
}

function request(host: string, path: string, headers: Record<string, string> = {}) {
  return new Request(`https://${host}${path}`, { headers: { host, ...headers } });
}

const upstreamHtml = () => new Response("<p>portal</p>", { status: 200, headers: { "content-type": "text/html" } });

describe("portal router host resolution and proxy contract", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("maps an active subdomain host to its Space and proxies any path to the portal origin", async () => {
    const upstream = vi.fn(async (_req: Request) => upstreamHtml());
    vi.stubGlobal("fetch", upstream);

    const response = await worker.fetch(request("acme.naelao.app", "/about"), env(), {} as ExecutionContext);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<p>portal</p>");
    expect(upstream).toHaveBeenCalledTimes(1);
    const forwarded = upstream.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe("https://portal.naelao.app/about");
    expect(forwarded.headers.get("x-naelao-space-id")).toBe("space-1");
    expect(forwarded.headers.get("x-naelao-tenant-id")).toBe("tenant-1");
    expect(forwarded.headers.get("x-naelao-portal-host")).toBe("acme.naelao.app");
  });

  it("maps a verified custom domain to its Space", async () => {
    const upstream = vi.fn(async (_req: Request) => upstreamHtml());
    vi.stubGlobal("fetch", upstream);

    const response = await worker.fetch(request("shop.example.com", "/products/1"), env(), {} as ExecutionContext);

    expect(response.status).toBe(200);
    const forwarded = upstream.mock.calls[0]?.[0] as Request;
    expect(forwarded.url).toBe("https://portal.naelao.app/products/1");
    expect(forwarded.headers.get("x-naelao-space-id")).toBe("space-1");
  });

  it("strips client-supplied x-naelao-* identity headers and cookies before proxying", async () => {
    const upstream = vi.fn(async (_req: Request) => upstreamHtml());
    vi.stubGlobal("fetch", upstream);

    await worker.fetch(request("acme.naelao.app", "/", {
      "x-naelao-user-id": "forged-user",
      "x-naelao-role": "owner",
      "x-naelao-tenant-id": "forged-tenant",
      "x-naelao-space-id": "forged-space",
      cookie: "naelao_session=abc",
    }), env(), {} as ExecutionContext);

    const forwarded = upstream.mock.calls[0]?.[0] as Request;
    expect(forwarded.headers.get("x-naelao-user-id")).toBeNull();
    expect(forwarded.headers.get("x-naelao-role")).toBeNull();
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(forwarded.headers.get("x-naelao-tenant-id")).toBe("tenant-1");
    expect(forwarded.headers.get("x-naelao-space-id")).toBe("space-1");
  });

  it("returns portal redirects to the client unchanged instead of following them", async () => {
    const upstream = vi.fn(async (_req: Request) => new Response(null, {
      status: 302,
      headers: { location: "https://portal.naelao.app/login" },
    }));
    vi.stubGlobal("fetch", upstream);

    const response = await worker.fetch(request("acme.naelao.app", "/private"), env(), {} as ExecutionContext);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://portal.naelao.app/login");
    expect((upstream.mock.calls[0]?.[0] as Request).redirect).toBe("manual");
  });

  it("answers unknown, look-alike and archived-Space hosts with 404 on every path and never proxies them", async () => {
    const upstream = vi.fn(async (_req: Request) => upstreamHtml());
    vi.stubGlobal("fetch", upstream);
    const hosts = ["nobody.naelao.app", "evil.naelao.app.attacker.com", "closed.naelao.app", "unknown.example.org"];
    for (const host of hosts) {
      for (const path of ["/", "/about", "/proxy"]) {
        const response = await worker.fetch(request(host, path), env(), {} as ExecutionContext);
        expect(response.status, `${host}${path}`).toBe(404);
      }
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("never forwards to an internal host: internal names return 404 and the upstream origin is pinned", async () => {
    const upstream = vi.fn(async (_req: Request) => upstreamHtml());
    vi.stubGlobal("fetch", upstream);

    for (const host of ["platform-db.internal", "naelao-router-staging.crzzphillip.workers.dev", "api.naelao.app"]) {
      const response = await worker.fetch(request(host, "/about"), env(), {} as ExecutionContext);
      expect(response.status, host).toBe(404);
    }
    expect(upstream).not.toHaveBeenCalled();

    await worker.fetch(request("acme.naelao.app", "//platform-db.internal/secret"), env(), {} as ExecutionContext);
    const forwarded = new URL((upstream.mock.calls[0]?.[0] as Request).url);
    expect(forwarded.hostname).toBe("portal.naelao.app");
  });

  it("keeps the management API unreachable from a portal host without an internal token", async () => {
    const upstream = vi.fn(async (_req: Request) => upstreamHtml());
    vi.stubGlobal("fetch", upstream);

    const response = await worker.fetch(request("acme.naelao.app", "/v1/domains"), env(), {} as ExecutionContext);

    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe("portal content security policy", () => {
  it("is set on pages, allows framing only for embeds, and leaves assets alone", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: Request) => new URL(input.url).pathname === "/app.js"
      ? new Response("x", { headers: { "content-type": "text/javascript" } })
      : new Response("<p></p>", { headers: { "content-type": "text/html; charset=utf-8" } })));
    const policy = async (path: string) => (await worker.fetch(request("acme.naelao.app", path), env(), {} as ExecutionContext)).headers.get("content-security-policy");
    expect(await policy("/about")).toContain("frame-ancestors 'self'");
    expect(await policy("/embed/chat")).toContain("frame-ancestors *");
    expect(await policy("/app.js")).toBeNull();
    vi.unstubAllGlobals();
  });
});
