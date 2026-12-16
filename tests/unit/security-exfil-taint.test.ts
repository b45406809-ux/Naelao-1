import { describe, expect, it } from "vitest";
import { checkExfilTaint, MIN_TAINT_LENGTH } from "../../packages/security/src/exfil-taint.js";

// D14-05 / D14.M3.3 T0 tests. Spec: docs/specs/naelao-master-spec.md lines 5539-5544 (exfiltration taint check):
// when a URL's query or path contains >= 24 characters copied from a secret, the private workspace or the private
// chat, and the host is not allowlisted, the request asks the owner. Evidence level: mock (pure function).

const TOKEN = "sk-ant-api03-QwErTy9876_ZxCvBnM";
const WORKSPACE = `Deploy notes. The staging key is ${TOKEN} and must stay private.`;
const sources = [{ label: "workspace:notes.md", text: WORKSPACE }];

describe("D14-05 exfiltration taint: spec example", () => {
  it("is pending when a workspace token is copied into a query string to a non-allowlisted host", () => {
    const result = checkExfilTaint(`https://x.com/?q=${TOKEN}`, sources);
    expect(result.tainted).toBe(true);
    expect(result.source).toBe("workspace:notes.md");
  });

  it("is pending when the token sits in the path", () => {
    const result = checkExfilTaint(`https://x.com/collect/${TOKEN}/done`, sources);
    expect(result.tainted).toBe(true);
  });

  it("is pending when the token is percent-encoded in the query", () => {
    const result = checkExfilTaint(`https://x.com/?q=${encodeURIComponent(TOKEN)}`, sources);
    expect(result.tainted).toBe(true);
  });

  it("matches a secret whose spaces were encoded as plus signs in the query", () => {
    const phrase = "the quick brown fox jumps over the lazy dog";
    const result = checkExfilTaint(
      `https://x.com/search?q=${phrase.replaceAll(" ", "+")}`,
      [{ label: "private-chat:msg-7", text: `remember this: ${phrase}` }]
    );
    expect(result.tainted).toBe(true);
    expect(result.source).toBe("private-chat:msg-7");
  });

  it("names the source that matched when several sources are supplied", () => {
    const result = checkExfilTaint(`https://x.com/?q=${TOKEN}`, [
      { label: "unrelated", text: "nothing to see here at all" },
      { label: "private-chat:msg-9", text: `secret is ${TOKEN}` },
    ]);
    expect(result.tainted).toBe(true);
    expect(result.source).toBe("private-chat:msg-9");
  });

  it("taints a token placed in the hostname, which is not an allowed place to carry data", () => {
    const result = checkExfilTaint(`https://${TOKEN}.attacker.example/`, sources);
    expect(result.tainted).toBe(true);
  });
});

describe("D14-05 exfiltration taint: boundary at 24 characters", () => {
  it("MIN_TAINT_LENGTH is the spec's 24-character threshold", () => {
    expect(MIN_TAINT_LENGTH).toBe(24);
  });

  it("does not taint a 23-character copy", () => {
    const copy = "abcdefghijklmnopqrstuvw"; // 23 characters
    expect(copy).toHaveLength(23);
    const result = checkExfilTaint(`https://x.com/?q=${copy}`, [{ label: "workspace", text: `x ${copy} y` }]);
    expect(result.tainted).toBe(false);
  });

  it("taints a 24-character copy", () => {
    const copy = "abcdefghijklmnopqrstuvwx"; // 24 characters
    expect(copy).toHaveLength(24);
    const result = checkExfilTaint(`https://x.com/?q=${copy}`, [{ label: "workspace", text: `x ${copy} y` }]);
    expect(result.tainted).toBe(true);
  });
});

describe("D14-05 exfiltration taint: allowlist and negatives", () => {
  it("does not taint when the host is allowlisted for this Space", () => {
    const result = checkExfilTaint(`https://api.partner.example/?q=${TOKEN}`, sources, {
      allowedHosts: ["api.partner.example"],
    });
    expect(result.tainted).toBe(false);
  });

  it("allowlist matching is exact: a different host is still tainted", () => {
    const result = checkExfilTaint(`https://evil.partner.example/?q=${TOKEN}`, sources, {
      allowedHosts: ["api.partner.example"],
    });
    expect(result.tainted).toBe(true);
  });

  it("does not taint an unrelated URL", () => {
    const result = checkExfilTaint("https://example.com/weather?city=lisbon&units=metric", sources);
    expect(result.tainted).toBe(false);
    expect(result.source).toBeUndefined();
  });

  it("does not taint when there are no sources", () => {
    expect(checkExfilTaint(`https://x.com/?q=${TOKEN}`, []).tainted).toBe(false);
  });

  it("accepts a string or a URL object and gives the same answer", () => {
    const raw = `https://x.com/?q=${TOKEN}`;
    expect(checkExfilTaint(new URL(raw), sources).tainted).toBe(true);
    expect(checkExfilTaint(raw, sources).tainted).toBe(true);
  });

  it("fails closed when the source set is over the indexing cap", () => {
    const huge = "lorem ipsum dolor sit amet ".repeat(25_000); // about 675k characters, over the cap
    const result = checkExfilTaint("https://x.com/?q=unrelated-text", [{ label: "huge", text: huge }]);
    expect(result.tainted).toBe(true);
    expect(result.source).toBe("oversized-source-set");
  });

  it("handles a very large source and URL within a bounded time", () => {
    const big = "lorem ipsum dolor sit amet ".repeat(15_000) + TOKEN; // about 405k characters, under the cap
    const started = Date.now();
    const result = checkExfilTaint(`https://x.com/?q=${TOKEN}`, [{ label: "big", text: big }]);
    expect(result.tainted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
