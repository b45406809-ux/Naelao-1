import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";

// D23-01: the public marketing site ships Pages control files (_headers, robots.txt, sitemap.xml, 404.html),
// a favicon and the head metadata (OG tags, canonical). Lint test over sites/naelao-com.

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "sites", "naelao-com");
const read = (name: string) => readFileSync(join(SITE, name), "utf8");

describe("D23-01 public site head and Pages files", () => {
  it("has _headers with security headers and a CSP", () => {
    const headers = read("_headers");
    expect(headers).toMatch(/^\/\*/m);
    expect(headers).toMatch(/Content-Security-Policy:/);
    expect(headers).toMatch(/X-Content-Type-Options:\s*nosniff/);
    expect(headers).toMatch(/Referrer-Policy:/);
    expect(headers).toMatch(/Strict-Transport-Security:/);
  });

  it("has a favicon, robots.txt, sitemap.xml and a 404 page", () => {
    expect(existsSync(join(SITE, "favicon.svg"))).toBe(true);
    expect(read("robots.txt")).toMatch(/Sitemap: https:\/\/naelao\.com\/sitemap\.xml/);
    expect(read("sitemap.xml")).toMatch(/<urlset[\s\S]*<loc>https:\/\/naelao\.com\/<\/loc>/);
    expect(read("404.html")).toMatch(/<title>[^<]*404|Page not found/i);
  });

  it("index.html declares favicon, canonical and Open Graph tags", () => {
    const html = read("index.html");
    expect(html).toMatch(/<link rel="icon"[^>]*favicon\.svg/);
    expect(html).toMatch(/<link rel="canonical" href="https:\/\/naelao\.com\/"/);
    for (const property of ["og:title", "og:description", "og:url", "og:image", "og:type"]) {
      expect(html).toMatch(new RegExp(`<meta property="${property}"`));
    }
  });
});
