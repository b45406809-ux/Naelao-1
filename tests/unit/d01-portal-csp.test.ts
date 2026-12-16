import { describe, expect, it } from "vitest";
import { portalContentSecurityPolicy } from "../../workers/portal-router/src/csp";

// D01.M3.1 for the Space portal (spec D01 section, accept A-D01-M3.1-1). Embed routes keep
// frame-ancestors open; every other portal page keeps framing to its own origin.

function directives(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) map.set(tokens[0].toLowerCase(), tokens.slice(1));
  }
  return map;
}

describe("portal Content-Security-Policy (D01.M3.1)", () => {
  it("restricts script to self and never allows eval or wildcards", () => {
    const d = directives(portalContentSecurityPolicy({ embed: false }));
    const script = d.get("script-src") ?? [];
    expect(script).toContain("'self'");
    expect(script).not.toContain("*");
    expect(script).not.toContain("'unsafe-eval'");
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
  });

  it("keeps non-embed pages framable only by their own origin", () => {
    const d = directives(portalContentSecurityPolicy({ embed: false }));
    expect(d.get("frame-ancestors")).toEqual(["'self'"]);
  });

  it("lets embed routes be framed by any parent, matching the existing embed contract", () => {
    const d = directives(portalContentSecurityPolicy({ embed: true }));
    expect(d.get("frame-ancestors")).toEqual(["*"]);
    expect(d.get("script-src") ?? []).not.toContain("*");
  });
});
