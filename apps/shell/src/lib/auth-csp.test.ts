import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// D01.M3.1 (spec line ~876, accept A-D01-M3.1-1): shell pages carry a Content-Security-Policy that keeps
// injected script from reading session credentials. Tests run the real middleware, not a helper.

function parsePolicy(value: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of value.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    directives.set(tokens[0]!.toLowerCase(), tokens.slice(1));
  }
  return directives;
}

describe("shell Content-Security-Policy (D01.M3.1)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["single-product root path", "naelao", "https://shell.test/login"],
    ["scoped product path", "", "https://shell.test/p/naelao/login"],
    ["multi-product root", "", "https://shell.test/"],
  ])("sets a CSP header on %s", async (_kind, slug, url) => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", slug);
    vi.resetModules();
    const { middleware } = await import("../middleware");

    const response = middleware(new NextRequest(url));
    const csp = response.headers.get("content-security-policy");

    expect(csp, "Content-Security-Policy header must be present").toBeTruthy();
    const directives = parsePolicy(csp ?? "");
    const scriptSrc = directives.get("script-src") ?? [];
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc.some((token) => token.startsWith("'nonce-"))).toBe(true);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("*");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'self'"]);
  });

  it.each([
    ["development", true],
    ["production", false],
    ["test", false],
  ])("allows 'unsafe-eval' and local http only under the dev server (NODE_ENV=%s)", async (mode, allowed) => {
    vi.stubEnv("NODE_ENV", mode);
    vi.resetModules();
    const { middleware } = await import("../middleware");

    const csp = middleware(new NextRequest("https://shell.test/login")).headers.get("content-security-policy");

    expect((parsePolicy(csp ?? "").get("script-src") ?? []).includes("'unsafe-eval'")).toBe(allowed);
    expect((parsePolicy(csp ?? "").get("connect-src") ?? []).includes("http://127.0.0.1:*")).toBe(allowed);
  });

  it("keeps the rewrite behaviour while adding the header", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("../middleware");

    const response = middleware(new NextRequest("https://shell.test/login"));

    expect(response.headers.get("x-middleware-rewrite")).toBe("https://shell.test/p/naelao/login");
    expect(response.headers.get("content-security-policy")).toBeTruthy();
  });
});
