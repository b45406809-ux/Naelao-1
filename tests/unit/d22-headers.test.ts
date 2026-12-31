import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// D22.W11 / D22.M6.4: every page type of the dashboard, portal and shell's static pages gets the security headers.
// Shell HTML routes get theirs from the middleware (apps/shell/src/lib/security-headers.test.ts).

type Rule = { source: string; headers: Array<{ key: string; value: string }> };
type Config = { headers?: () => Promise<Rule[]> };

const require = createRequire(new URL("../../apps/dashboard/package.json", import.meta.url));
const { pathToRegexp } = require("next/dist/compiled/path-to-regexp") as { pathToRegexp: (source: string) => RegExp };

/** The headers Next would send for `path`: every matching rule, later rules winning. */
async function headersFor(app: string, path: string): Promise<Map<string, string>> {
  const url = new URL(`../../apps/${app}/next.config.mjs`, import.meta.url);
  const config = ((await import(fileURLToPath(url))) as { default: Config }).default;
  const out = new Map<string, string>();
  for (const rule of (await config.headers?.()) ?? []) {
    if (pathToRegexp(rule.source).test(path)) for (const h of rule.headers) out.set(h.key.toLowerCase(), h.value);
  }
  return out;
}

const directive = (csp: string, name: string) =>
  csp.split(";").map((p) => p.trim().split(/\s+/)).find((t) => t[0] === name)?.slice(1);

function expectBaseline(h: Map<string, string>) {
  expect(h.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  expect(h.get("x-content-type-options")).toBe("nosniff");
  for (const off of ["camera=()", "geolocation=()", "payment=()"]) expect(h.get("permissions-policy")).toContain(off);
}

function expectCsp(h: Map<string, string>, ancestors: string) {
  const csp = h.get("content-security-policy") ?? "";
  expect(directive(csp, "default-src")).toEqual(["'self'"]);
  expect(directive(csp, "object-src")).toEqual(["'none'"]);
  expect(directive(csp, "base-uri")).toEqual(["'self'"]);
  expect(directive(csp, "form-action")).toEqual(["'self'"]);
  expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");
  expect(directive(csp, "script-src")).not.toContain("*");
  expect(directive(csp, "frame-ancestors")).toEqual([ancestors]);
}

describe("D22.W11 dashboard and portal security headers", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it.each(["/", "/login", "/reset-password", "/dashboard", "/dashboard/spaces/s1/kb", "/api/session"])("dashboard %s", async (path) => {
    const h = await headersFor("dashboard", path);
    expectBaseline(h);
    expectCsp(h, "'none'");
    expect(h.get("permissions-policy")).toContain("microphone=()");
  });

  it.each(["/", "/login", "/catalog", "/launch", "/space-1", "/space-1/auth", "/embedded-space"])("portal %s", async (path) => {
    const h = await headersFor("portal", path);
    expectBaseline(h);
    expectCsp(h, "'self'");
    expect(h.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("portal embed routes may be framed by any site and keep the other headers", async () => {
    const h = await headersFor("portal", "/embed/space-1");
    expectBaseline(h);
    expectCsp(h, "*");
    expect(h.has("x-frame-options")).toBe(false);
  });

  it("portal connects to the API origin the build calls", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://127.0.0.1:8787");
    const h = await headersFor("portal", "/space-1");
    expect(directive(h.get("content-security-policy") ?? "", "connect-src")).toContain("http://127.0.0.1:8787");
  });
});

describe("D22.W11 shell pages outside the middleware", () => {
  it("the static offline page gets a locked-down policy and the baseline headers", async () => {
    const h = await headersFor("shell", "/offline.html");
    expectBaseline(h);
    const csp = h.get("content-security-policy") ?? "";
    expect(directive(csp, "default-src")).toEqual(["'none'"]);
    // Its own script shows the chats saved on this device (D22.M6.3); nothing else may run.
    expect(directive(csp, "script-src")).toEqual(["'self'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
  });

  it("leaves the API proxy alone", async () => {
    expect((await headersFor("shell", "/api/naelao/v1/x")).size).toBe(0);
  });

  it("page routes get no second policy from the config (the middleware's nonce policy is the only one)", async () => {
    const h = await headersFor("shell", "/login");
    expect(h.has("content-security-policy")).toBe(false);
  });
});
