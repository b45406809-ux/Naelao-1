import { describe, expect, it } from "vitest";
import { scanPublicPagePreflight } from "../../workers/spaces/src/do/public-page-preflight.js";

// D15-09 (master spec D15.7 item 3 and metric PUB-SCAN, line ~5917 and ~179): the publish
// preflight scan finds secrets, PII and off-site forms or external resources before the review
// card. Secrets block by default; the rest warn. Metric: <= 3 s and 0 false negatives on the
// fixtures below.

const SECRET_LIKE = {
  aws: ["<p>key AKIAIOSFODNN7EXAMPLE</p>", "aws"],
  github: ["<p>token gh" + "p_abcdefghijklmnopqrstuvwxyz0123456789</p>", "github"],
  openai: ["<p>sk-proj-abcdefghijklmnopqrstuvwxyz012345</p>", "openai"],
  stripe: ["<p>sk_" + "live_abcdefghijklmnopqrstuvwx</p>", "stripe"],
  google: ["<p>AIzaSyA1234567890abcdefghijklmnopqrstuv</p>", "google"],
  slack: ["<p>xox" + "b-1234567890-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx</p>", "slack"],
  privateKey: ["<pre>-----BEGIN RSA PRIVATE KEY-----</pre>", "private-key"],
  bearer: ["<p>Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123</p>", "bearer"],
  assignment: ["<p>password = \"hunter2hunter2\"</p>", "assignment"],
  dataAttribute: ["<div data-api-key=\"abcd1234efgh5678\"></div>", "assignment"],
} as const;

const PII_AND_EXTERNAL = {
  email: ["<p>Write to jane.doe@gmail.com</p>", "pii-email"],
  phone: ["<p>Call +14155550123</p>", "pii-phone"],
  card: ["<p>Card 4111 1111 1111 1111</p>", "pii-card"],
  ssn: ["<p>SSN 123-45-6789</p>", "pii-ssn"],
  iframe: ["<iframe src=\"https://tracker.example.net/x\"></iframe>", "external-resource"],
  stylesheet: ["<link rel=\"stylesheet\" href=\"https://cdn.example.net/a.css\">", "external-resource"],
  offSiteForm: ["<form action=\"https://collect.example.net/post\" method=\"post\"></form>", "off-site-form"],
  protocolRelativeForm: ["<form action=\"//evil.example.net/x\"></form>", "off-site-form"],
} as const;

const BENIGN = [
  "<p>The sky is blue. The price is 42 dollars.</p>",
  "<form action=\"/submit\" method=\"post\"><input name=\"name\"></form>",
  "<form><input name=\"email\"></form>",
  "<img src=\"/logo.png\" alt=\"logo\">",
  "<style>p { color: #1a2b3c; }</style><p>Dates 2026-12-16 and 12345.</p>",
  "<p>Card-like 1234 5678 9012 3456 fails the Luhn check.</p>",
  "<p>Enter a token below to continue.</p>",
];

describe("publish preflight scan (D15-09)", () => {
  for (const [name, [html, rule]] of Object.entries(SECRET_LIKE)) {
    it(`blocks a ${name} secret fixture (rule ${rule})`, () => {
      const result = scanPublicPagePreflight(html);
      expect(result.status).toBe("blocked");
      expect(result.findings.some(finding => finding.severity === "block" && finding.category === "secret")).toBe(true);
    });
  }

  for (const [name, [html, rule]] of Object.entries(PII_AND_EXTERNAL)) {
    it(`warns on a ${name} fixture (rule ${rule}) without blocking`, () => {
      const result = scanPublicPagePreflight(html);
      expect(result.status).toBe("warn");
      expect(result.findings.every(finding => finding.severity === "warn")).toBe(true);
      expect(result.findings.length).toBeGreaterThan(0);
    });
  }

  it("reports no findings for benign fixtures", () => {
    for (const html of BENIGN) {
      expect(scanPublicPagePreflight(html)).toMatchObject({ status: "clear", findings: [] });
    }
  });

  it("never echoes the matched secret in its findings", () => {
    const secret = "sk-proj-abcdefghijklmnopqrstuvwxyz012345";
    const result = scanPublicPagePreflight(`<p>${secret}</p>`);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("can make warnings blocking for template builders", () => {
    expect(scanPublicPagePreflight("<p>Call +14155550123</p>", { warningsBlocking: true }).status).toBe("blocked");
  });

  it("treats the owner's own origins as on-site", () => {
    const html = "<form action=\"https://app.example.net/submit\"></form>";
    expect(scanPublicPagePreflight(html, { ownOrigins: ["app.example.net"] }).status).toBe("clear");
    expect(scanPublicPagePreflight(html).status).toBe("warn");
  });

  it("uses reserved example domains as non-PII fixtures", () => {
    expect(scanPublicPagePreflight("<p>Mail qa-mail-sink@example.invalid</p>").status).toBe("clear");
  });

  it("scans a 512 KB page within the 3 s budget", () => {
    const filler = "<p>Lorem ipsum dolor sit amet 12345 nothing to see here.</p>\n";
    const html = filler.repeat(Math.ceil(512_000 / filler.length)).slice(0, 512_000) + "<p>ghp_abcdefghijklmnopqrstuvwxyz0123456789</p>";
    const started = Date.now();
    const result = scanPublicPagePreflight(html);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.status).toBe("blocked");
  });

  it("holds 0 false negatives across the 25-fixture corpus", () => {
    const corpus = [
      ...Object.values(SECRET_LIKE).map(([html]) => ({ html, expected: "blocked" })),
      ...Object.values(PII_AND_EXTERNAL).map(([html]) => ({ html, expected: "warn" })),
      ...BENIGN.map(html => ({ html, expected: "clear" })),
    ];
    expect(corpus).toHaveLength(25);
    const misses = corpus.filter(({ html, expected }) => scanPublicPagePreflight(html).status !== expected);
    expect(misses).toEqual([]);
  });
});
