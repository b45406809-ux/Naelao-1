import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error mjs script without type declarations
import { checkLinks, checkBannedPhrases, lintSite } from "../../infra/scripts/d23-site-lint.mjs";

// D23-03: offline link resolution, mailto subject encoding and banned marketing phrases on sites/naelao-com.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const files = new Set(["index.html", "pricing/index.html", "404.html"]);

describe("D23-03 site link checker and banned-phrase lint", () => {
  it("accepts resolvable internal links, anchors and encoded mailto subjects", () => {
    const html = '<h1 id="how">x</h1><a href="#how">a</a><a href="/pricing">p</a><a href="mailto:hello@naelao.com?subject=Managed%20assistant%20pilot">m</a>';
    expect(checkLinks(html, files)).toEqual([]);
  });

  it("flags an internal href whose target is not in the site", () => {
    expect(checkLinks('<a href="/missing-page">x</a>', files)).toEqual([
      { kind: "link", href: "/missing-page", reason: "target not in site" },
    ]);
  });

  it("flags an anchor with no target id", () => {
    expect(checkLinks('<a href="#pricing">x</a>', files)).toEqual([
      { kind: "link", href: "#pricing", reason: "missing anchor target" },
    ]);
  });

  it("flags a mailto subject that is not encoded", () => {
    const findings = checkLinks('<a href="mailto:hello@naelao.com?subject=Managed assistant">x</a>', files);
    expect(findings.map((f: { reason: string }) => f.reason)).toEqual(["subject not encoded"]);
  });

  it("flags javascript: and empty hrefs", () => {
    const findings = checkLinks('<a href="javascript:alert(1)">x</a><a href="">y</a>', files);
    expect(findings.map((f: { reason: string }) => f.reason)).toEqual(["disallowed scheme", "empty href"]);
  });

  it("flags banned phrases and passes clean copy", () => {
    expect(checkBannedPhrases("We guaranteed 100% uptime")).toHaveLength(2);
    expect(checkBannedPhrases("A managed assistant for your team")).toEqual([]);
  });

  it("the shipped naelao-com site is clean", () => {
    expect(lintSite(join(ROOT, "sites/naelao-com"))).toEqual([]);
  });
});
