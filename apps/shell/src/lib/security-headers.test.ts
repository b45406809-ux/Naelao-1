import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { generateCspNonce, shellContentSecurityPolicy, SHELL_SECURITY_HEADERS } from "./auth-csp";

// D22.W11 / D22.M6.4: the header set the shell serves, asserted on the real middleware output.

function directives(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) map.set(tokens[0]!, tokens.slice(1));
  }
  return map;
}

describe("D22.W11 shell security headers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("generates distinct base64 nonces of at least 128 bits", () => {
    const a = generateCspNonce();
    const b = generateCspNonce();
    expect(a).not.toBe(b);
    expect(atob(a).length).toBe(16);
  });

  it("script-src is nonce-based with strict-dynamic and never unsafe-inline or unsafe-eval", () => {
    const policy = shellContentSecurityPolicy("abcdefghijklmnopqrstuv==");
    const scriptSrc = directives(policy).get("script-src") ?? [];
    expect(scriptSrc).toEqual(["'self'", "'nonce-abcdefghijklmnopqrstuv=='", "'strict-dynamic'"]);
    expect(policy).not.toContain("'unsafe-eval'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  it("rejects a malformed nonce rather than emitting it into the header", () => {
    expect(() => shellContentSecurityPolicy("x; script-src *")).toThrow();
  });

  it.each([
    ["single-product root path", "naelao", "https://shell.test/login"],
    ["scoped product path", "", "https://shell.test/p/naelao/login"],
    ["multi-product root", "", "https://shell.test/"],
  ])("middleware sends the full header set on %s", async (_kind, slug, url) => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", slug);
    vi.resetModules();
    const { middleware } = await import("../middleware");

    const response = middleware(new NextRequest(url));
    const csp = response.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];

    expect(nonce, "CSP must carry a per-request nonce").toBeTruthy();
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("permissions-policy")).toContain("microphone=(self)");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    for (const name of Object.keys(SHELL_SECURITY_HEADERS)) expect(response.headers.get(name.toLowerCase())).toBeTruthy();

    const scriptSrc = directives(csp).get("script-src") ?? [];
    expect(scriptSrc).toContain("'strict-dynamic'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(directives(csp).get("object-src")).toEqual(["'none'"]);
    expect(directives(csp).get("frame-ancestors")).toEqual(["'self'"]);
  });

  it("forwards the same nonce to Next on the request so its inline scripts can match it", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("../middleware");

    const response = middleware(new NextRequest("https://shell.test/login"));
    const csp = response.headers.get("content-security-policy") ?? "";
    const forwarded = response.headers.get("x-middleware-request-x-nonce");
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];

    expect(nonce).toBeTruthy();
    expect(forwarded).toBe(nonce);
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
  });

  it("keeps the rewrite behaviour while adding the headers", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("../middleware");

    const response = middleware(new NextRequest("https://shell.test/login"));
    expect(response.headers.get("x-middleware-rewrite")).toBe("https://shell.test/p/naelao/login");
    expect(response.headers.get("content-security-policy")).toBeTruthy();
  });
});
